import { defaults, freshVault, context, requireValue, integer, findLive, Problem, canSeed } from './vault.mjs';
import { bulk, deckOperation, editorOperation } from './library.mjs';
import { presetView, calibrate } from './fsrs.mjs';
import { review, state } from './study.mjs';
import { detail, query, tagList } from './browser.mjs';
import { stats } from './statistics.mjs';
import { noteMedia, noteTypeMedia } from './render.mjs';

function updateSettings(ctx, p) {
  const {prefs} = ctx.v;
  const choices = {language:['zh','en'],theme:['light','dark'],reduced_motion:[true,false],follow_system_zone:[true,false]};
  for (const [key,values] of Object.entries(choices)) {
    if (key in p) {
      requireValue(values.includes(p[key]), 'Invalid ' + key);
      prefs[key] = p[key];
    }
  }
  if ('rollover_hour' in p) ctx.s.meta.day_rollover_hour = integer(p.rollover_hour,0,23);
  if ('tz_offset_s' in p) prefs.tz_offset_s = integer(p.tz_offset_s,-86400,86400);
  return {meta:state(context(ctx.v,ctx.now,ctx.tz),{include_review:false}).meta};
}

function presetOperation(ctx,method,p) {
  const preset = p.preset_uid ? findLive(ctx.s.presets,p.preset_uid,'Preset') : ctx.presets.values().next().value;
  if (method === 'preset.evaluate_fsrs') {
    const events = ctx.events.filter(e => e.preset_uid === preset.uid);
    requireValue(!p.optimize || events.length <= 5000,'Use the native app to optimize more than 5,000 reviews');
    const result = calibrate(preset,events,defaults,p);
    if (result.applied) preset.updated_at_ms = ctx.stamp;
    return result;
  }
  if (p.desired_retention != null) {
    requireValue(Number.isFinite(p.desired_retention) && p.desired_retention >= 0.7 && p.desired_retention <= 0.98);
    preset.desired_retention = p.desired_retention;
  }
  if (p.max_interval_days != null) preset.max_interval_days = integer(p.max_interval_days,1,36500);
  if (p.reset_defaults) preset.fsrs7_params_json = JSON.stringify(defaults);
  preset.updated_at_ms = ctx.stamp;
  return {preset:presetView(preset),presets:[...ctx.presets.values()].map(presetView)};
}

function mediaCheck(ctx,p) {
  const refs = new Set();
  const files = ctx.v.files;
  const paths = new Set(files.map(f => f.path.normalize('NFC')));
  for (const type of ctx.types.values()) for (const path of noteTypeMedia(type)) refs.add(path.normalize('NFC'));
  for (const note of ctx.notes.values()) {
    if (!ctx.decks.has(note.deck_uid)) continue;
    for (const path of noteMedia(note,paths)) refs.add(path.normalize('NFC'));
  }
  const unused = files.filter(f => !refs.has(f.path.normalize('NFC')));
  if (p.delete_unused === true) ctx.v.files = files.filter(f => refs.has(f.path.normalize('NFC')));
  return {total_files_on_disk:ctx.v.files.length,total_bytes_on_disk:ctx.v.files.reduce((sum,f)=>sum+f.bytes,0),
    referenced_count:refs.size,missing_files:[...refs].filter(x=>!paths.has(x)),unused_files:p.delete_unused ? [] : unused.map(f=>f.path),
    deleted_unused:files.length-ctx.v.files.length};
}

export function dispatch(ctx, method, p) {
  switch (method) {
    case 'vault.state': return state(ctx,p);
    case 'demo.seed': {
      requireValue(canSeed(ctx),
        '示例只能载入空白学习库。Load the demo into a new vault only.', 'CONFLICT',409);
      const demo = freshVault(ctx.now,ctx.tz,true);
      const prefs = ctx.v.prefs;
      Object.assign(ctx.v,demo,{prefs});
      return {seeded:true,decks:demo.snapshot.decks.length,notes:demo.snapshot.notes.length,cards:demo.snapshot.cards.length};
    }
    case 'deck.create': case 'deck.rename': case 'deck.delete': case 'deck.set_limits': return deckOperation(ctx,method,p);
    case 'editor.save_note': case 'editor.load_note': case 'editor.delete_note': case 'editor.preview':
    case 'editor.check_duplicate': case 'editor.save_template': return editorOperation(ctx,method,p);
    case 'review.commit': case 'review.render': case 'review.bury': case 'review.suspend':
    case 'review.custom_study': case 'review.undo': return review(ctx,method,p);
    case 'browser.query': return query(ctx,p);
    case 'browser.bulk': return bulk(ctx,p);
    case 'browser.card_detail': return detail(ctx,p);
    case 'tag.list': return tagList(ctx,p);
    case 'stats.report': return stats(ctx,p);
    case 'settings.update': return updateSettings(ctx,p);
    case 'preset.update': case 'preset.evaluate_fsrs': return presetOperation(ctx,method,p);
    case 'media.check': return mediaCheck(ctx,p);
    default: throw new Problem('METHOD_NOT_ALLOWED','Operation unavailable on the cloud service',403);
  }
}
