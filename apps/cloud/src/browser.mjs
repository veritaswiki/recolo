import { cardStates, inDeck, integer, requireValue } from './vault.mjs';
import { advance, DAY, interval } from './fsrs.mjs';
import { plain, renderedCard } from './render.mjs';
import { cardInfo, duration, nextState } from './study.mjs';

function row(ctx,c) {
  const note = ctx.notes.get(c.note_uid);
  const info = cardInfo(ctx,c);
  const due = (c.due_at_ms - ctx.now) / 1000;
  const time = duration(Math.abs(due));
  const label = !c.state ? ['新卡','New'] : due <= 0 ? ['到期','Due'] : [time.label_zh,time.label_en];
  return {...info, title:plain(note.front_md).slice(0,190), preview:plain(note.back_md || note.extra_md).slice(0,240),
    tags:JSON.parse(note.tags_json), fsrs_s:c.fsrs_s, fsrs_d:c.fsrs_d, due_label_zh:label[0], due_label_en:label[1]};
}

function inState(ctx,c,name) {
  switch (name) {
    case 'all': case '': return true;
    case 'suspended': return c.suspended;
    case 'buried': return c.buried;
    case 'leech': return c.is_leech;
    case 'due': return c.state !== 'new' && c.due_at_ms <= ctx.now && !c.suspended && !c.buried;
    case 'learn': case 'learning': return c.state === 'learning' || c.state === 'relearning';
    case 'young': return c.state === 'review' && c.interval_days < 21;
    case 'mature': return c.state === 'review' && c.interval_days >= 21;
    default: return c.state === name;
  }
}

function matches(ctx,c,token) {
  const pos = token.indexOf(':');
  const field = token.slice(0,pos);
  const value = token.slice(pos+1).replaceAll('"','');
  if (pos > 0) {
    switch (field) {
      case 'is': return inState(ctx,c,value);
      case 'deck': return inDeck(c.deck_path.toLowerCase(),value);
      case 'note': return c.note_type_name.toLowerCase().includes(value);
      case 'card': return c.template_name.toLowerCase().includes(value) || String(c.ordinal) === value;
      case 'tag': return value === 'none' ? !c.tags.length : c.tags.some(t => inDeck(t.toLowerCase(),value));
      case 'nid': return value.split(',').includes(c.note_uid);
      case 'cid': return value.split(',').includes(c.card_uid);
      case 'added': case 'edited': return ctx.day - ctx.getDay(field === 'added' ? c.created_at_ms : c.updated_at_ms) < Number(value);
      case 'rated': {
        const parts = value.split(':');
        const days = Number(parts[0]);
        if (!(days > 0)) return false;
        const rating = parts.length > 1 ? Number(parts[1]) : null;
        if (parts.length > 1 && (!Number.isInteger(rating) || rating < 1 || rating > 4)) return false;
        return ctx.events.some(e => e.card_uid === c.card_uid && ctx.day - e.day_offset < days && (rating == null || e.rating === rating));
      }
      case 'prop': {
        const m = /^(ivl|interval|reps|lapses|due|s|d|stability|difficulty|retrievability|r)(<=|>=|!=|=|<|>)(-?\d+(?:\.\d+)?)$/.exec(value);
        if (!m) return false;
        const x = ({ivl:c.interval_days,interval:c.interval_days,reps:c.reps,lapses:c.lapses,
          due:c.state === 'new' ? null : ctx.getDay(c.due_at_ms)-ctx.day, s:c.fsrs_s,stability:c.fsrs_s,d:c.fsrs_d,difficulty:c.fsrs_d,
          retrievability:c.retrievability,r:c.retrievability})[m[1]];
        const y = Number(m[3]);
        return x != null && ({'<':x<y,'<=':x<=y,'=':x===y,'!=':x!==y,'>=':x>=y,'>':x>y})[m[2]];
      }
    }
  }
  const n = ctx.notes.get(c.note_uid);
  return (n.search_norm + ' ' + n.fields_json + ' ' + c.deck_path).toLowerCase().includes(token.replaceAll('"',''));
}

// Quoted terms, unary negation, groups, implicit AND, and OR. No dynamic SQL.
function compile(ctx,query) {
  requireValue(typeof query === 'string' && query.length <= 1500,'Invalid query');
  const input = query.toLowerCase().match(/-?\(|\)|(?:"[^"]*"|[^\s()"]+)+/g) || [];
  requireValue(input.length <= 100, 'Query too complex');
  let i = 0;
  function group() {
    const groups = [[]];
    while (i < input.length) {
      const item = input[i++];
      if (item === ')') break;
      if (item === 'or') { groups.push([]); continue; }
      if (item === 'and') continue;
      const negative = item[0] === '-';
      const word = negative ? item.slice(1) : item;
      const predicate = word === '(' ? group() : c => matches(ctx,c,word);
      groups.at(-1).push(negative ? c => !predicate(c) : predicate);
    }
    const active = groups.filter(tests => tests.length);
    return active.length ? c => active.some(tests => tests.every(test => test(c))) : () => true;
  }
  return group();
}

export function query(ctx,p) {
  const match = compile(ctx,p.query || '');
  const offset = integer(p.offset ?? 0,0,10000000), limit = integer(p.limit ?? 50,1,1000);
  const sort_by = p.sort_by || 'due', sort_dir = p.sort_dir || '';
  const key = ({title:'title',due:'due_at_ms',deck:'deck_path',state:'state',reps:'reps',lapses:'lapses',
    created:'created_at_ms',updated:'updated_at_ms',interval:'interval_days'})[sort_by] || 'due_at_ms';
  const rows = ctx.cards.filter(c => inDeck(ctx.decks.get(c.deck_uid).full_path,p.deck_prefix))
    .map(c => row(ctx,c)).filter(c => inState(ctx,c,p.state || 'all') &&
      (!p.tag || c.tags.some(t => inDeck(t.toLowerCase(),p.tag.toLowerCase()))) && match(c));
  rows.sort((a,b) => {
    const diff = typeof a[key] === 'string' ? a[key].localeCompare(b[key]) : a[key]-b[key];
    return (sort_dir === 'desc' ? -diff : diff) || b.created_at_ms - a.created_at_ms || a.card_uid.localeCompare(b.card_uid);
  });
  return {total:rows.length, offset,limit,sort_by,sort_dir,rows:rows.slice(offset,offset+limit)};
}

export function detail(ctx,p) {
  const c = ctx.cards.find(x => x.uid === p.card_uid);
  requireValue(c, 'Card not found','NOT_FOUND',404);
  const offset = integer(p.history_offset ?? 0,0,10000000), limit = integer(p.history_limit ?? 50,1,500);
  let memory = {};
  const history = ctx.events.filter(e => e.card_uid === c.uid).map(e => {
    const preset = ctx.presets.get(e.preset_uid) || ctx.preset(c), w = JSON.parse(preset.fsrs7_params_json);
    memory = advance(e.is_first_review ? {} : e.baseline ?? memory,e.elapsed_days || 0,e.rating,w);
    return {reviewed_at_ms:e.reviewed_at_ms, day_iso:ctx.iso(e.day_offset), rating:e.rating, duration_ms:e.duration_ms,
      elapsed_days:e.elapsed_days, scheduled_days:interval(memory,w,preset.desired_retention,preset.max_interval_days),
      state_before:cardStates[e.state_before], state_after:cardStates[nextState(e)]};
  }).reverse();
  return {...row(ctx,c), ...renderedCard(ctx,c), revision:ctx.cardRev(c),
    history:history.slice(offset,offset+limit), total_history:history.length};
}

export function tagList(ctx,p) {
  const notes = new Set(ctx.cards.filter(c => inDeck(ctx.decks.get(c.deck_uid).full_path,p.deck_prefix)).map(c => c.note_uid));
  const totals = new Map();
  for (const id of notes) {
    for (const t of JSON.parse(ctx.notes.get(id).tags_json)) totals.set(t,(totals.get(t) || 0) + 1);
  }
  return {tags:[...totals].map(([tag,count]) => ({tag,count})).sort((a,b) => b.count - a.count || a.tag.localeCompare(b.tag))};
}
