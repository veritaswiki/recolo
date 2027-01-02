import { DAY, curve, clamp } from './fsrs.mjs';
import { dayISO, inDeck, integer } from './vault.mjs';

const round = v => Math.round(v * 10) / 10;
const names = ['again','hard','good','easy'];
const zeros = count => Array(count).fill(0);
const bucket = n => [1,3,7,14,21,30,90,Infinity].findIndex(edge => n < edge);
const buttons = () => ({again:0,hard:0,good:0,easy:0});
const emptyDay = () => ({reviews:0,total_ms:0,new_cards:0,added_notes:0,...buttons()});

function memoryProfile(ctx,cards) {
  const states = {new_count:0,learning:0,relearning:0,young:0,mature:0,suspended:0,buried:0};
  const maturity = {new_count:0,learning:0,young:0,mature:0,suspended:0};
  const bins = {intervals:zeros(8),stability:zeros(8),difficulty:zeros(10),retrievability:zeros(10),interval_cards:0,modeled_cards:0};
  const forecast = Array.from({length:90},(_,i)=>({day_offset:i,day_iso:ctx.iso(ctx.day+i),count:0}));
  let overdue = 0, intervals = 0, stability = 0, difficulty = 0, recall = 0;
  for (const c of cards) {
    const days = c.last_review_ms == null ? null : Math.max(0,(c.due_at_ms - c.last_review_ms)/DAY);
    const kind = c.suspended ? 'suspended' : !c.state ? 'new_count' : c.state === 1 ? 'learning' :
      c.state === 3 ? 'relearning' : days >= 21 ? 'mature' : 'young';
    maturity[kind === 'relearning' ? 'learning' : kind]++;
    states[!c.suspended && ctx.buried(c) ? 'buried' : kind]++;
    if (c.suspended || !c.state) continue;
    const due = ctx.getDay(c.due_at_ms) - ctx.day;
    if (due < 0) overdue++;
    else if (due < 90) forecast[due].count++;
    if (ctx.buried(c)) continue;
    if (days != null) {
      bins.intervals[bucket(days)]++;
      intervals += days;
      bins.interval_cards++;
    }
    if (c.fsrs_s) {
      const r = curve(c,JSON.parse(ctx.preset(c).fsrs7_params_json))(ctx.elapsed(c)).recall;
      bins.stability[bucket(c.fsrs_s)]++;
      bins.difficulty[clamp(Math.floor(c.fsrs_d)-1,0,9)]++;
      bins.retrievability[clamp(Math.floor(10*r),0,9)]++;
      stability += c.fsrs_s;
      difficulty += c.fsrs_d;
      recall += r;
      bins.modeled_cards++;
    }
  }
  const n = bins.modeled_cards || 1;
  return {total_cards:cards.length, maturity, states_7:states, forecast, overdue_count:overdue, tomorrow_count:forecast[1].count,
    histograms:{...bins,mean_interval_days:round(intervals/(bins.interval_cards||1)),mean_stability_days:round(stability/n),
      mean_difficulty:round(difficulty/n),mean_retrievability_pct:round(100*recall/n)}};
}

function retention(events,today) {
  const windows = [['today',0,0],['yesterday',1,1],['last_7d',0,6],['last_30d',0,29],['last_365d',0,364],['all_time',0,Infinity]];
  function rate(rows) {
    const passed = rows.filter(e => e.rating > 1).length;
    return {passed,total:rows.length,pct:rows.length ? round(100*passed/rows.length) : null};
  }
  return windows.map(([key,min,max]) => {
    const rows = events.filter(e => today - e.day_offset >= min && today - e.day_offset <= max);
    return {key,short_gap:rate(rows.filter(e => e.elapsed_days != null && e.elapsed_days < 21)),
      long_gap:rate(rows.filter(e => e.elapsed_days >= 21)),all:rate(rows)};
  });
}

function calendar(ctx,p,days) {
  const current = new Date((ctx.epoch+ctx.day)*DAY);
  const year = integer(p.cal_year || current.getUTCFullYear(), 1, 9999);
  const month = integer(p.cal_month || current.getUTCMonth()+1, 1, 12);
  const start = new Date(0);
  start.setUTCFullYear(year,month-1,1);
  const monday = start.getTime()/DAY - (start.getUTCDay()+6)%7;
  const result = {year,month,active_days:0,total_reviews:0,total_ms:0,cells:[]};
  for (let i=0;i<42;i++) {
    const date = new Date((monday+i)*DAY);
    const in_month = date.getUTCMonth()+1 === month;
    const {reviews,total_ms} = days.get(monday+i-ctx.epoch) || emptyDay();
    result.cells.push({day_iso:dayISO(monday+i),day_num:date.getUTCDate(),in_month,reviews,total_ms});
    if (in_month && reviews) {
      result.active_days++;
      result.total_reviews += reviews;
      result.total_ms += total_ms;
    }
  }
  return result;
}

export function stats(ctx,p) {
  const day = ctx.day;
  const matches = id => !p.deck_prefix || inDeck(ctx.decks.get(id)?.full_path || '',p.deck_prefix);
  const days = new Map(), distinct = new Map(), first = [];
  const hours = Array.from({length:24},(_,hour) => ({hour,reviews:0,passed:0}));
  let oldest = day;
  function entry(d) {
    if (!days.has(d)) days.set(d,emptyDay());
    oldest = Math.min(d,oldest);
    return days.get(d);
  }
  for (const n of ctx.notes.values()) if (matches(n.deck_uid)) entry(ctx.getDay(n.created_at_ms)).added_notes++;
  for (const e of ctx.events) {
    if (!matches(e.deck_uid)) continue;
    const d = entry(e.day_offset);
    d.reviews++;
    d.total_ms += e.duration_ms;
    d.new_cards += Number(e.is_first_review);
    d[names[e.rating-1]]++;
    if (!distinct.has(e.day_offset)) distinct.set(e.day_offset,new Set());
    const ids = distinct.get(e.day_offset);
    if (!ids.has(e.card_uid) && e.state_before === 2 && !e.is_first_review) first.push(e);
    ids.add(e.card_uid);
  }
  const period = p.period_days == null ? 30 : integer(p.period_days,-1000000,1000000);
  const count = clamp(period <= 0 ? day-oldest+1 : period,1,3650);
  for (const e of ctx.events) {
    if (!matches(e.deck_uid) || e.day_offset <= day-count || e.day_offset > day) continue;
    const h = hours[new Date(e.reviewed_at_ms+ctx.tz*1000).getUTCHours()];
    h.reviews++;
    h.passed += Number(e.rating > 1);
  }
  const series = n => Array.from({length:n},(_,i) => day-n+1+i);
  const daily = series(count).map(d => ({day_iso:ctx.iso(d),...(days.get(d) || emptyDay())}));
  const totals = buttons();
  for (const d of daily) for (const name of names) totals[name] += d[name];
  const today = days.get(day) || emptyDay();
  const selected = /^\d{4}-\d\d-\d\d$/.test(p.selected_day_iso) ? Date.parse(p.selected_day_iso)/DAY-ctx.epoch : day;
  const selectedDay = Number.isInteger(selected) ? selected : day;
  let streak = 0;
  const end = today.reviews ? day : day-1;
  while (days.get(end-streak)?.reviews) streak++;
  const {added_notes, ...selection} = days.get(selectedDay) || emptyDay();
  return {loaded:true,day_iso:ctx.iso(day),streak_days:streak,
    today:{reviews:today.reviews,cards:distinct.get(day)?.size || 0,total_ms:today.total_ms,avg_ms:Math.floor(today.total_ms/(today.reviews||1))},
    daily,buttons:totals,hours:hours.map(({hour,reviews,passed})=>({hour,reviews,retention_pct:round(100*passed/(reviews||1))})),
    year_activity:series(365).map(d => ({day_iso:ctx.iso(d),reviews:days.get(d)?.reviews || 0})),
    true_retention:retention(first,day),desired_retention_pct:round(ctx.presets.values().next().value.desired_retention*100),
    calendar_month:calendar(ctx,p,days), selected_day:{day_iso:ctx.iso(selectedDay),cards:distinct.get(selectedDay)?.size || 0,
      ...selection}, ...memoryProfile(ctx,ctx.cards.filter(c => matches(c.deck_uid)))};
}
