import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { unzipSync, zipSync } from 'fflate';
import { unpack } from '../src/tar.mjs';
import { pack } from '../src/tar.mjs';
import { hash } from '../src/storage.mjs';
import { mediaRefs, noteMedia, noteTypeMedia, render } from '../src/render.mjs';
import { client } from './support.mjs';

test('a selected sibling can use the unspent parent quota without changing global counts', async () => {
  const {rpc} = client('scoped-queue');
  const parent = await rpc('deck.create',{name:'Course'});
  await rpc('deck.set_limits',{deck_uid:parent.deck_uid,new_limit:1,review_limit:1});
  for (const name of ['Course::A','Course::B::Unit']) {
    const {deck_uid} = await rpc('deck.create',{name});
    await rpc('editor.save_note',{deck_uid,field_values:[name,'Answer']});
  }
  // Select the sibling that sorts second, independent of random card IDs.
  const global = await rpc('vault.state');
  const deck_prefix = global.active_card.deck_path === 'Course::A' ? 'Course::B' : 'Course::A';
  const scoped = await rpc('vault.state',{deck_prefix});
  assert.ok(scoped.active_card?.deck_path.startsWith(deck_prefix));
  assert.deepEqual(scoped.active_card.queue_remaining,{due:0,new:1,learning:0});
  assert.equal(scoped.totals.new,1);
  assert.deepEqual(scoped.decks,global.decks);
  assert.deepEqual(scoped.totals,global.totals);
  const {card_uid,revision} = scoped.active_card;
  const after = await rpc('review.commit',{card_uid,expected_revision:revision,rating:3,deck_prefix});
  assert.equal(after.active_card,null);
  assert.equal((await rpc('vault.state',{deck_prefix:global.active_card.deck_path})).active_card,null);
  assert.equal(after.decks.find(d=>d.uid===parent.deck_uid).new_left,0);
  // The same isolation applies to already learned cards under a review limit.
  await rpc('review.undo',{expected_event_uid:after.undo_event_uid});
  await rpc('browser.bulk',{action:'set_due',days:0,card_uids:[global.active_card.card_uid,card_uid]});
  const due = await rpc('vault.state',{deck_prefix});
  assert.equal(due.active_card.card_uid,card_uid);
  assert.deepEqual(due.active_card.queue_remaining,{due:1,new:0,learning:0});
  assert.equal(due.totals.due,1);
});

test('reset retracts only effective reviews, frees quotas and keeps forgotten history out of Anki', async () => {
  const {rpc,bytes} = client('reset');
  const {deck_uid} = await rpc('deck.create',{name:'Reset'});
  await rpc('deck.set_limits',{deck_uid,new_limit:2,review_limit:20});
  for (const word of ['A','B']) await rpc('editor.save_note',{deck_uid,field_values:[word,'Answer']});
  const first = (await rpc('vault.state')).active_card.card_uid;
  const grade = card_uid => rpc('review.commit',{card_uid,rating:3});
  const undone = await grade(first);
  await rpc('review.undo',{expected_event_uid:undone.undo_event_uid});
  const firstGrade = await grade(first);
  const second = firstGrade.active_card.card_uid;
  const kept = await grade(second);
  const bulk = action => rpc('browser.bulk',{card_uids:[first,first,'not-found'],action});
  await rpc('browser.bulk',{card_uids:[first],action:'set_due',days:0});
  const last = await grade(first);
  assert.equal(last.totals.events,3);
  assert.deepEqual(await bulk('reset'),{affected:1});
  const reset = await rpc('vault.state');
  assert.equal(reset.totals.events,1);
  assert.equal(reset.study_day.studied_today,1);
  assert.equal(reset.active_card.card_uid,first);
  assert.equal(reset.active_card.reps,0);
  assert.equal(reset.decks[0].new_left,1);
  assert.equal(reset.undo_event_uid,kept.undo_event_uid);
  assert.equal((await rpc('stats.report')).today.reviews,1);
  await rpc('review.undo',{expected_event_uid:last.undo_event_uid},409);
  await bulk('reset');
  const files = unpack(gunzipSync(await bytes('/api/download/backup')));
  const read = path => new TextDecoder().decode(files.get('records/'+path));
  const retractions = read('event_retractions.jsonl').trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(retractions.map(r=>r.reason),['undo','user_delete','user_delete']);
  assert.deepEqual(retractions.map(r=>r.target_event_uid),[undone,firstGrade,last].map(s=>s.undo_event_uid));
  const snapshot = JSON.parse(read('snapshot.json'));
  assert.deepEqual(snapshot.daily_counters,[{day_offset:reset.study_day.day_offset,new_cards_today:1,
    reviews_today:1,cum_new_cards_global:1,cum_reviews_global:1}]);
  assert.equal(snapshot.cards.find(c=>c.uid===second).last_global_rev_seen,1);
  const copy = client('reset-anki');
  const imported = await copy.request('/api/upload/apkg',await bytes('/api/download/apkg'));
  assert.equal(imported.status,200);
  assert.equal((await imported.json()).result.replayed_events,1);
  const ungraded = await rpc('review.undo',{expected_event_uid:kept.undo_event_uid});
  assert.equal(ungraded.totals.events,0);
  assert.equal(ungraded.totals.new,2);
});

test('cleanup retains rendered Markdown images, including references and titled destinations', async () => {
  const {rpc,request,bytes} = client('images');
  for (const name of ['diagram.png','inline.png','unused.png']) {
    assert.equal((await request('/api/upload/media',name,{'X-Filename':name})).status,200);
  }
  const {deck_uid} = await rpc('deck.create',{name:'Illustrations'});
  const text = '![diagram][image]\n\n[image]: /media/diagram.png "Diagram"';
  // Older notes may have no explicit media list at all.
  const fields = [text,'![inline](/media/inline.png "Caption")'];
  assert.deepEqual([...noteMedia({media_refs_json:'[]',fields_json:JSON.stringify(fields)})],
    ['media/diagram.png','media/inline.png']);
  await rpc('editor.save_note',{deck_uid,field_values:fields});
  const card = (await rpc('vault.state')).active_card;
  assert.match(card.front_html,/src="\/media\/diagram.png"/);
  assert.match(card.back_html,/src="\/media\/inline.png"/);
  const check = await rpc('media.check');
  assert.deepEqual(check.unused_files,['media/unused.png']);
  assert.deepEqual(check.missing_files,[]);
  assert.equal((await rpc('media.check',{delete_unused:true})).deleted_unused,1);
  for (const name of ['diagram.png','inline.png']) assert.equal(await (await request('/media/'+name)).text(),name);
  assert.equal((await request('/media/unused.png')).status,404);
  const copy = client('images-restore');
  assert.equal((await copy.request('/api/upload/backup',await bytes('/api/download/backup'))).status,200);
  assert.deepEqual((await copy.rpc('media.check')).missing_files,[]);
});

test('HTML attachment attributes decode once before query, fragment and path handling',() => {
  const fields = [
    '<img src="A&amp;B.png"><img src="A&#38;B.png"><img src="A&#x26;B.png">',
    '<img data-src="skip.png" SRC = "media/C&amp;D%20E.png?x=1&amp;y=2">',
    "<audio src='recolo-asset://media/a&#38;b.ogg#play'></audio><video src=/media/v&amp;w.mp4></video>",
    '<img src="A&amp;amp;B.png"> [sound:raw&amp;sound.wav]',
    '<img src="https&#58;//example.org/file.png"><img src="..&#47;bad.png"><img src="a&#92;b.png">',
    '![md](A&amp;B.png) <img src="A&amp;B.png">',
  ];
  assert.deepEqual(mediaRefs(fields),['media/A&B.png','media/C&D E.png','media/a&b.ogg',
    'media/v&w.mp4','media/A&amp;B.png','media/raw&amp;sound.wav']);
  const type = {note_type:{kind:'normal'},fields:[{name:'Front'}],templates:[{ord:0,qfmt:'{{Front}}',afmt:''}]};
  const {front_html} = render(type,[fields[1]],'',[],0);
  assert.match(front_html,/src="\/media\/C%26D%20E\.png"/);
  assert.doesNotMatch(front_html,/skip\.png/);
});

test('legacy references are repaired only when the field and stored files confirm the alias',() => {
  const note = {fields_json:JSON.stringify(['<img src="A&amp;B.png">','<img src="A&#38;B.png">']),
    media_refs_json:JSON.stringify(['media/A&amp;B.png','media/A&','media/unrelated&amp;file.png'])};
  const available = new Set(['media/A&B.png','media/unrelated&file.png']);
  assert.deepEqual([...noteMedia(note,available)],['media/A&B.png','media/unrelated&amp;file.png']);
  available.add('media/A&amp;B.png');
  assert.deepEqual([...noteMedia(note,available)],['media/A&amp;B.png','media/A&B.png','media/unrelated&amp;file.png']);
  assert.deepEqual([...noteMedia(note,new Set())],['media/A&amp;B.png','media/A&','media/unrelated&amp;file.png','media/A&B.png']);
});

test('imported entity-escaped field images survive cleanup, backup and scoped Anki export',async () => {
  const source = client('html-media-source');
  const {deck_uid} = await source.rpc('deck.create',{name:'Figures'});
  const fields = ['<img src="A&amp;B.png">','<img src="A&#38;B.png">',''];
  await source.rpc('editor.save_note',{deck_uid,field_values:fields});
  const pkg = unzipSync(await source.bytes('/api/download/apkg'));
  const bytes = s => new TextEncoder().encode(s);
  pkg.media = bytes(JSON.stringify({0:'A&B.png',1:'unused.png'}));
  pkg[0] = bytes('diagram');
  pkg[1] = bytes('orphan');
  const copy = client('html-media-import');
  const imported = await copy.request('/api/upload/apkg',zipSync(pkg));
  assert.equal(imported.status,200);
  const {active_card} = await copy.rpc('vault.state');
  assert.match(active_card.front_html,/src="\/media\/A%26B\.png"/);
  const audit = await copy.rpc('media.check');
  assert.deepEqual(audit.missing_files,[]);
  assert.deepEqual(audit.unused_files,['media/unused.png']);
  // Simulate the additional stale references recorded by older workers.
  await copy.rpc('editor.save_note',{deck_uid:active_card.deck_uid,note_uid:active_card.note_uid,
    field_values:fields,media_refs:['media/A&amp;B.png','media/A&']});
  const cleaned = await copy.rpc('media.check',{delete_unused:true});
  assert.deepEqual(cleaned.missing_files,[]);
  assert.equal(cleaned.deleted_unused,1);
  assert.equal(await (await copy.request('/media/A%26B.png')).text(),'diagram');
  const backup = await copy.bytes('/api/download/backup');
  const records = unpack(gunzipSync(backup));
  const snapshot = JSON.parse(new TextDecoder().decode(records.get('records/snapshot.json')));
  assert.deepEqual(JSON.parse(snapshot.notes[0].media_refs_json),['media/A&B.png']);
  assert.deepEqual(JSON.parse(snapshot.notes[0].fields_json),fields);
  const restored = client('html-media-backup');
  assert.equal((await restored.request('/api/upload/backup',backup)).status,200);
  const out = unzipSync(await restored.bytes('/api/download/apkg?deck_prefix=Figures'));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(out.media)),{0:'A&B.png'});
  assert.deepEqual(out[0],pkg[0]);
});

test('typed cloze expectations include only active answers, without hints or surrounding text', async () => {
  const {rpc} = client('cloze');
  const type = (await rpc('vault.state')).note_types.find(t=>t.kind==='cloze');
  const qfmt = '{{cloze:Text}}<br>{{type:cloze:Text}}';
  const preview = (cloze_ordinal,typed_answer) => rpc('editor.preview',{note_type_uid:type.uid,qfmt,afmt:qfmt,
    field_values:['France: {{c1::Paris::city}}. {{c2::Lyon}} and {{c2::<b>Nice</b>}}.'],cloze_ordinal,typed_answer});
  const one = await preview(1,'Paris');
  assert.equal(one.type_answer_expected,'Paris');
  assert.equal(one.exact_match,true);
  assert.doesNotMatch(one.front_html,/Paris/);
  const two = await preview(2,'Lyon, Nice');
  assert.equal(two.type_answer_expected,'Lyon, Nice');
  assert.equal(two.exact_match,true);
  assert.equal((await preview(2,'Paris')).exact_match,false);
  const nested = cloze_ordinal => rpc('editor.preview',{note_type_uid:type.uid,qfmt,afmt:qfmt,cloze_ordinal,
    field_values:['Try {{c1::writing {{c2::C# &amp; F#::languages}}::activity}}.']});
  assert.equal((await nested(1)).type_answer_expected,'writing C# & F#');
  const inner = await nested(2);
  assert.equal(inner.type_answer_expected,'C# & F#');
  assert.deepEqual(inner.cloze_ordinals,[1,2]);
  assert.doesNotMatch(inner.front_html,/C#/);
});

test('an audio-only question in a later field survives Anki export and import', async () => {
  const {rpc,request,bytes} = client('listening');
  const {deck_uid} = await rpc('deck.create',{name:'Listening'});
  const {uid:note_type_uid} = (await rpc('vault.state')).note_types.find(t=>t.name==='Basic');
  await rpc('editor.save_template',{note_type_uid,qfmt:'{{Back}}',afmt:'{{Front}}'});
  assert.equal((await request('/api/upload/media','speech',{'X-Filename':'word.wav'})).status,200);
  const save = (field_values,status) => rpc('editor.save_note',{deck_uid,note_type_uid,field_values},status);
  assert.equal((await save(['Word','[sound:word.wav]'])).card_count,1);
  await save(['[sound:word.wav]',''],400);
  const copy = client('listening-import');
  const imported = await copy.request('/api/upload/apkg',await bytes('/api/download/apkg'));
  assert.equal(imported.status,200);
  assert.equal((await imported.json()).result.cards_imported,1);
  assert.deepEqual((await copy.rpc('vault.state')).active_card.front_audio,['word.wav']);
  assert.equal(await (await copy.request('/media/word.wav')).text(),'speech');
});

test('hint fields stay collapsed, including rich text and recordings on either side',async () => {
  const {rpc} = client('hint-fields');
  const {uid:note_type_uid} = (await rpc('vault.state')).note_types.find(t=>t.name==='Basic');
  const qfmt = '{{Front}} {{HiNt:back}} {{hint:Missing}} {{hint:Deck}}';
  const afmt = '{{FrontSide}}<hr>{{hint:Back}}';
  const preview = back => rpc('editor.preview',{note_type_uid,qfmt,afmt,field_values:[
    'Question [sound:prompt.wav]',back]});
  const card = await preview('**Paris** [sound:clue one.wav] [sound:clue one.wav] [sound:../bad.wav]');
  assert.deepEqual(card.front_audio,['prompt.wav']);
  assert.deepEqual(card.back_audio,[]);
  for (const [html,count] of [[card.front_html,1],[card.back_html,2]]) {
    const hints = html.match(/<details class="recolo-hint">[\s\S]*?<\/details>/g);
    assert.equal(hints?.length,count);
    assert.match(hints[0],/<summary>Show Back<\/summary><div class="recolo-hint-body">/);
    assert.match(hints[0],/<strong>Paris<\/strong>/);
    assert.equal(hints[0].match(/<audio src="\/media\/clue%20one.wav"/g)?.length,1);
    assert.doesNotMatch(html.replaceAll(hints[0],''),/Paris|clue|details|\[sound:|bad.wav/);
  }
  for (const back of ['',' \t\n ']) {
    const empty = await preview(back);
    assert.doesNotMatch(empty.front_html+empty.back_html,/details|summary/);
  }
  const hidden = await rpc('editor.preview',{note_type_uid,
    qfmt:'{{^Front}}{{hint:Back}}{{/Front}}{{Front}}',field_values:['Question','Hidden']});
  assert.doesNotMatch(hidden.front_html,/details|Hidden/);
});

test('hint labels and bodies cannot inject summary or details markup',() => {
  const type = {note_type:{kind:'normal'},fields:[{name:'A & <B>'}],
    templates:[{ord:0,qfmt:'{{hint:A & <B>}}',afmt:''}]};
  const {front_html} = render(type,[
    '</details><script>bad()</script></div></DIV><div class="clue"><b>Safe</b></div>'],'',[],0);
  assert.match(front_html,/<summary>Show A &amp; &lt;B&gt;<\/summary>/);
  assert.doesNotMatch(front_html,/<script>/);
  assert.equal(front_html.match(/<\/details>/g)?.length,1);
  assert.equal(front_html.match(/<\/div>/gi)?.length,3);
  assert.match(front_html,/<div class="clue"><b>Safe<\/b><\/div>/);
});

test('literal template audio follows visible sections and field order independently on each side',async () => {
  const {rpc} = client('template-sides');
  const {uid:note_type_uid} = (await rpc('vault.state')).note_types.find(t=>t.name==='Basic');
  const qfmt = '<b>[sound:prompt.wav]{{Front}}</b>[SOUND: prompt.wav ]' +
    '{{#Back}}[sound:hint.ogg]{{/Back}}{{^Back}}[sound:fallback.ogg]{{/Back}}';
  const afmt = '{{FrontSide}}<hr>[sound:answer.wav]{{Back}}[sound:answer.wav]';
  const preview = back => rpc('editor.preview',{note_type_uid,qfmt,afmt,field_values:[
    'Question [sound:field.wav] [sound:prompt.wav]',back]});
  const full = await preview('Answer [sound:other.wav]');
  assert.deepEqual(full.front_audio,['prompt.wav','field.wav','hint.ogg']);
  assert.deepEqual(full.back_audio,['answer.wav','other.wav']);
  assert.match(full.front_html,/<b>.*Question/);
  assert.match(full.back_html,/Question[\s\S]*Answer/);
  assert.doesNotMatch(full.front_html+full.back_html,/\[sound:/i);
  const empty = await preview('');
  assert.deepEqual(empty.front_audio,['prompt.wav','field.wav','fallback.ogg']);
  assert.deepEqual(empty.back_audio,['answer.wav']);
});

test('incomplete audio tags stay visible and invalid filenames cannot become players or media references',async () => {
  const {rpc} = client('template-filenames');
  const {uid:note_type_uid} = (await rpc('vault.state')).note_types.find(t=>t.name==='Basic');
  const qfmt = '[sound:unfinished [sound:音.wav] [sound:../bad.wav] [sound:bad%2Ffile.wav]' +
    '[sound:https://example.org/a.wav] [sound:] [sound:/media/voice%20one.wav] {{Front}}';
  await rpc('editor.save_template',{note_type_uid,qfmt,afmt:'{{FrontSide}}'});
  const preview = await rpc('editor.preview',{note_type_uid,field_values:['[sound:音.wav]','']});
  assert.deepEqual(preview.front_audio,['音.wav','voice one.wav']);
  assert.deepEqual(preview.back_audio,[]);
  assert.match(preview.front_html,/\[sound:unfinished /);
  assert.doesNotMatch(preview.front_html,/bad|example\.org|voice%20one/);
  assert.deepEqual((await rpc('media.check')).missing_files,['media/音.wav','media/voice one.wav']);
});

test('sound tags refer to filenames, while HTML and Markdown media use URLs',() => {
  assert.deepEqual(mediaRefs(['[sound:clip%20one.wav] [sound:clip one.wav] [sound:clip%25.wav]',
    '<img src="pic%20one.png"> ![page](/media/page%20two.png)']),
    ['media/pic one.png','media/page two.png','media/clip%20one.wav','media/clip one.wav','media/clip%25.wav']);
  // Stale names saved by older imports must not block backup or cleanup.
  const note = {fields_json:JSON.stringify(['[sound:clip%20one.wav]']),
    media_refs_json:JSON.stringify(['media/clip one.wav','media/other.wav'])};
  const available = new Set(['media/clip%20one.wav','media/other.wav']);
  assert.deepEqual([...noteMedia(note,available)],['media/clip%20one.wav','media/other.wav']);
  available.add('media/clip one.wav');
  assert.deepEqual([...noteMedia(note,available)],['media/clip one.wav','media/other.wav','media/clip%20one.wav']);
});

test('template recordings survive cleanup and travel only with the exported note types',async () => {
  const {rpc,request,bytes} = client('template-assets');
  const types = (await rpc('vault.state')).note_types;
  const basic = types.find(t=>t.name==='Basic').uid;
  const typed = types.find(t=>t.name==='Basic (type in the answer)').uid;
  for (const name of ['prompt.wav','answer.wav','optional.wav','other.wav','orphan.wav']) {
    assert.equal((await request('/api/upload/media',name,{'X-Filename':name})).status,200);
  }
  await rpc('editor.save_template',{note_type_uid:basic,qfmt:'[sound:prompt.wav] {{Front}}',
    afmt:'{{FrontSide}}[sound:answer.wav]{{Back}}{{^Back}}[sound:optional.wav]{{/Back}}'});
  await rpc('editor.save_template',{note_type_uid:typed,qfmt:'[sound:other.wav] {{Front}}',afmt:'{{Back}}'});
  assert.deepEqual((await rpc('media.check')).unused_files,['media/orphan.wav']);
  for (const [name,note_type_uid] of [['Selected',basic],['Other',typed]]) {
    const {deck_uid} = await rpc('deck.create',{name});
    await rpc('editor.save_note',{deck_uid,note_type_uid,field_values:['Question','Answer']});
  }
  assert.equal((await rpc('media.check',{delete_unused:true})).deleted_unused,1);
  const copy = client('template-import');
  const response = await copy.request('/api/upload/apkg',await bytes('/api/download/apkg?deck_prefix=Selected'));
  assert.equal(response.status,200);
  assert.equal((await response.json()).result.media_files_imported,3);
  const card = (await copy.rpc('vault.state')).active_card;
  assert.deepEqual(card.front_audio,['prompt.wav']);
  assert.deepEqual(card.back_audio,['answer.wav']);
  for (const name of ['prompt.wav','answer.wav','optional.wav']) {
    assert.equal(await (await copy.request('/media/'+name)).text(),name);
  }
  assert.equal((await copy.request('/media/other.wav')).status,404);
  assert.deepEqual((await copy.rpc('media.check')).missing_files,[]);
  assert.equal((await copy.rpc('media.check',{delete_unused:true})).deleted_unused,0);
  await rpc('editor.save_template',{note_type_uid:basic,qfmt:'{{Front}}',afmt:'{{Back}}'});
  assert.deepEqual((await rpc('media.check')).unused_files.sort(),['media/answer.wav','media/optional.wav','media/prompt.wav']);
});

test('first grades use only the new quota, subsequent grades only the review quota', async () => {
  const {rpc} = client('quota-types');
  const parent = await rpc('deck.create',{name:'Course'});
  const {deck_uid} = await rpc('deck.create',{name:'Course::Unit'});
  await rpc('deck.set_limits',{deck_uid:parent.deck_uid,new_limit:2,review_limit:1});
  for (const word of ['One','Two']) await rpc('editor.save_note',{deck_uid,field_values:[word,'Answer']});
  const {card_uid} = (await rpc('vault.state')).active_card;
  const first = await rpc('review.commit',{card_uid,rating:1});
  const usage = state => state.decks.map(d=>[d.new_today,d.reviewed_today,d.new_left,d.review_left]);
  assert.deepEqual(usage(first),[[1,0,1,1],[1,0,1,1]]);
  assert.equal(first.study_day.studied_today,1);
  await rpc('browser.bulk',{action:'set_due',card_uids:[card_uid],days:0});
  assert.equal((await rpc('vault.state')).active_card.card_uid,card_uid);
  const second = await rpc('review.commit',{card_uid,rating:3});
  assert.deepEqual(usage(second),[[1,1,1,0],[1,1,1,0]]);
  assert.equal(second.study_day.studied_today,2);
  assert.equal(second.active_card.state,'new');
  const undo = await rpc('review.undo',{expected_event_uid:second.undo_event_uid});
  assert.deepEqual(usage(undo),usage(first));
});

test('ordinary typed answers preserve punctuation, decode entities and ignore audio tags', async () => {
  const {rpc} = client('typed-punctuation');
  const {deck_uid} = await rpc('deck.create',{name:'Code'});
  const type = (await rpc('vault.state')).note_types.find(t=>t.name==='Basic (type in the answer)');
  const answer = 'C# & `x` * y';
  await rpc('editor.save_note',{deck_uid,note_type_uid:type.uid,field_values:['Language','<b>C#</b> &amp; `x` * y']});
  const card = (await rpc('vault.state')).active_card;
  assert.equal(card.type_answer_expected,answer);
  const graded = typed_answer => rpc('review.render',{card_uid:card.card_uid,typed_answer});
  assert.equal((await graded(answer)).exact_match,true);
  assert.equal((await graded('C & x y')).exact_match,false);
  const preview = await rpc('editor.preview',{note_type_uid:type.uid,field_values:['Language','C# [sound:test.wav]']});
  assert.equal(preview.type_answer_expected,'C#');
});

test('only cloze-filtered question fields create cards and appear in editor previews', async () => {
  const {rpc} = client('cloze-fields');
  const {deck_uid} = await rpc('deck.create',{name:'Science'});
  const type = (await rpc('vault.state')).note_types.find(t=>t.kind==='cloze');
  const note_type_uid = type.uid;
  const field_values = ['{{c1::ATP}} and {{c3::ADP}}','Extra {{c2::other}}'];
  const {note_uid,card_count} = await rpc('editor.save_note',{deck_uid,note_type_uid,field_values});
  assert.equal(card_count,2);
  assert.deepEqual((await rpc('editor.load_note',{note_uid})).cloze_ordinals,[1,3]);
  const preview = qfmt => rpc('editor.preview',{note_type_uid,field_values,cloze_ordinal:2,qfmt});
  const standard = await preview('{{cloze:Text}} {{Back Extra}}');
  assert.deepEqual(standard.cloze_ordinals,[1,3]);
  assert.equal(standard.active_cloze,1);
  assert.deepEqual((await preview('{{type:cloze:Back Extra}}')).cloze_ordinals,[2]);
  assert.deepEqual((await preview('{{Text}}')).cloze_ordinals,[1,2,3]);
  await rpc('editor.save_template',{note_type_uid,qfmt:'{{cloze:Back Extra}}',afmt:'{{cloze:Text}}'});
  const {rows} = await rpc('browser.query',{});
  assert.deepEqual(rows.map(r=>r.ordinal),[2]);
  assert.match(rows[0].title,/ATP/);
});

test('a deliberately cardless note cannot block template edits or resurrect its deleted card', async () => {
  const {rpc} = client('cardless-template');
  const {deck_uid} = await rpc('deck.create',{name:'Cards'});
  const type = (await rpc('vault.state')).note_types.find(t=>t.name==='Basic');
  const note_type_uid = type.uid;
  for (const word of ['Removed','Kept']) {
    await rpc('editor.save_note',{deck_uid,note_type_uid,field_values:[word,'Answer']});
  }
  const cards = (await rpc('browser.query',{})).rows;
  const card_uid = cards.find(c=>c.title==='Removed').card_uid;
  await rpc('browser.bulk',{action:'delete',card_uids:[card_uid]});
  const update = await rpc('editor.save_template',{note_type_uid,expected_revision:type.revision,
    qfmt:'<b>{{Front}}</b>',afmt:'{{Back}}',css:'.card { color: blue }'});
  assert.ok(update.ok);
  const current = await rpc('vault.state');
  assert.equal(current.totals.notes,2);
  assert.equal(current.totals.cards,1);
  assert.notEqual(current.active_card.card_uid,card_uid);
  assert.match(current.active_card.front_html,/Kept/);
  assert.match(current.active_card.front_html,/<b>/);
  assert.match(current.active_card.css,/blue/);
  await rpc('editor.save_note',{deck_uid,note_type_uid,field_values:['','only back']},400);
});

test('static labels cannot generate a question when its field is empty',async () => {
  const {rpc} = client('question-labels');
  const {deck_uid} = await rpc('deck.create',{name:'Prompts'});
  const types = (await rpc('vault.state')).note_types;
  const basic = types.find(t=>t.name==='Basic').uid;
  const reverse = types.find(t=>t.name==='Basic (and reversed card)').uid;
  const template = (note_type_uid,template_ordinal,qfmt) => rpc('editor.save_template',
    {note_type_uid,template_ordinal,qfmt,afmt:'{{Back}}'});
  await template(basic,0,'Question: {{Front}}');
  const save = (note_type_uid,field_values,status=200) => rpc('editor.save_note',
    {deck_uid,note_type_uid,field_values},status);
  await save(basic,['','Answer'],400);
  await save(basic,['  ','Answer'],400);
  await template(reverse,1,'Translate: {{Back}}');
  assert.equal((await save(reverse,['Word',''])).card_count,1);
  assert.equal((await save(reverse,['Word','Translation'])).card_count,2);
  assert.equal((await save(reverse,['Word','[sound:spoken.wav]'])).card_count,2);
  await template(basic,0,'{{#Back}}Name the capital{{/Back}}');
  assert.equal((await save(basic,['','Paris'])).card_count,1);
  await template(basic,0,'Name a European capital');
  assert.equal((await save(basic,['','Rome'])).card_count,1);
});

test('template reconciliation may remove the final card and later restore its schedule',async () => {
  const {rpc,revision} = client('empty-after-template');
  const {deck_uid} = await rpc('deck.create',{name:'Templates'});
  const {uid:note_type_uid} = (await rpc('vault.state')).note_types.find(t=>t.name==='Basic');
  const edit = qfmt => rpc('editor.save_template',{note_type_uid,qfmt,afmt:'{{FrontSide}} {{Back}}'});
  const save = (field_values,note_uid,status) => rpc('editor.save_note',{deck_uid,note_type_uid,field_values,note_uid},status);
  const {note_uid} = await save(['Front only','']);
  const original = await rpc('editor.load_note',{note_uid});
  const {card_uid} = (await rpc('vault.state')).active_card;
  await rpc('review.commit',{card_uid,rating:3});
  const before = await rpc('browser.card_detail',{card_uid});
  await save(['Both','Answer']);
  await edit('{{Back}}');
  const after = await rpc('vault.state');
  assert.deepEqual([after.totals.notes,after.totals.cards,after.totals.events],[2,1,1]);
  assert.match(after.active_card.front_html,/Answer/);
  assert.deepEqual((await rpc('editor.load_note',{note_uid})).field_values,original.field_values);
  const current = await revision();
  await save(['New',''],undefined,400);
  await save(['Edited',''],note_uid,400);
  assert.equal(await revision(),current);
  await edit('{{Front}}');
  assert.equal((await rpc('vault.state')).totals.cards,2);
  const restored = await rpc('browser.card_detail',{card_uid});
  assert.deepEqual([restored.reps,restored.due_at_ms,restored.total_history],[1,before.due_at_ms,1]);
});

test('explicit due dates and custom study unbury selected cards without unsuspending them',async () => {
  const {rpc,bytes} = client('reschedule-buried');
  const {deck_uid} = await rpc('deck.create',{name:'Scheduling'});
  await rpc('editor.save_note',{deck_uid,field_values:['Prompt','Answer']});
  const {card_uid} = (await rpc('vault.state')).active_card;
  const bulk = (action,days) => rpc('browser.bulk',{action,days,card_uids:[card_uid]});
  const active = async () => (await rpc('vault.state')).active_card;
  await bulk('bury');
  assert.equal(await active(),null);
  await bulk('set_due',0);
  assert.equal((await active())?.card_uid,card_uid);
  await bulk('set_due',2);
  await bulk('bury');
  const ahead = await rpc('review.custom_study',{deck_uid,mode:'study_ahead',ahead_days:3});
  assert.equal(ahead.affected,1);
  assert.equal(ahead.active_card?.card_uid,card_uid);
  await rpc('review.commit',{card_uid,rating:1});
  await bulk('bury');
  const lapsed = await rpc('review.custom_study',{deck_uid,mode:'preview_lapsed'});
  assert.equal(lapsed.affected,1);
  assert.equal(lapsed.active_card?.card_uid,card_uid);
  await bulk('suspend');
  await bulk('bury');
  await bulk('set_due',4);
  const files = unpack(gunzipSync(await bytes('/api/download/backup')));
  const [card] = JSON.parse(new TextDecoder().decode(files.get('records/snapshot.json'))).cards;
  assert.equal(card.suspended,true);
  assert.equal(card.buried_until_day,-1);
  assert.equal(card.fsrs_due_at_ms,card.due_at_ms);
  assert.equal(await active(),null);
});

test('literal template images render local sources only and survive cleanup and Anki transfer',async () => {
  const {rpc,request,bytes} = client('template-images');
  const {deck_uid} = await rpc('deck.create',{name:'Figures'});
  const {uid:note_type_uid} = (await rpc('vault.state')).note_types.find(t=>t.name==='Basic');
  for (const name of ['diagram.png','answer.jpg','alternate.png','unused.png']) {
    assert.equal((await request('/api/upload/media',name,{'X-Filename':name})).status,200);
  }
  const qfmt = '<img data-src="unused.png" SRC = "diagram.png" alt="A &amp; B" width="96" ' +
    'onerror="bad()" srcset="unused.png 2x" style="display:none"> {{Front}}' +
    '{{^Back}}<img src=alternate.png>{{/Back}}';
  const afmt = "{{FrontSide}}<img src='recolo-asset://media/answer.jpg'>{{Back}}";
  await rpc('editor.save_template',{note_type_uid,qfmt,afmt});
  await rpc('editor.save_note',{deck_uid,note_type_uid,field_values:['Question','Answer']});
  const checkCard = card => {
    assert.match(card.front_html,/<img src="\/media\/diagram\.png"/);
    assert.match(card.front_html,/alt="A &amp; B"/);
    assert.match(card.front_html,/width="96"/);
    assert.doesNotMatch(card.front_html,/alternate|onerror|srcset|style=|data-src|&lt;img/i);
    assert.match(card.back_html,/<img src="\/media\/answer\.jpg"/);
    assert.equal(card.back_html.match(/<img /g).length,2);
  };
  checkCard((await rpc('vault.state')).active_card);
  const preview = await rpc('editor.preview',{note_type_uid,field_values:['Question','']});
  assert.match(preview.front_html,/src="\/media\/alternate\.png"/);
  const audit = await rpc('media.check');
  assert.deepEqual(audit.unused_files,['media/unused.png']);
  assert.deepEqual(audit.missing_files,[]);
  assert.equal((await rpc('media.check',{delete_unused:true})).deleted_unused,1);
  const copy = client('template-images-anki');
  const response = await copy.request('/api/upload/apkg',await bytes('/api/download/apkg?deck_prefix=Figures'));
  assert.equal(response.status,200);
  assert.equal((await response.json()).result.media_files_imported,3);
  checkCard((await copy.rpc('vault.state')).active_card);
  assert.equal(await (await copy.request('/media/diagram.png')).text(),'diagram.png');
});

test('unsafe image sources and forged attributes cannot become active template markup',async () => {
  const {rpc} = client('invalid-template-images');
  const {uid:note_type_uid} = (await rpc('vault.state')).note_types.find(t=>t.name==='Basic');
  const sources = ['https://example.org/p.png','//example.org/p.png','javascript:alert(1)',
    'data:image/png,abc','../a.png','%2e%2e%2fa.png','/api/health','x&#58;bad','/media/../a.png'];
  const qfmt = sources.map(src=>'<img src="'+src+'">').join('') +
    '<img data-src="ignored.png"><img alt="src=ignored.png"><b>{{Front}}</b>';
  const card = await rpc('editor.preview',{note_type_uid,qfmt,field_values:['Keep','']});
  assert.doesNotMatch(card.front_html,/<img\b/i);
  assert.match(card.front_html,/<b>.*Keep/);
});

test('noteTypeMedia extracts local CSS url() attachments and ignores comments, strings, and unsafe URLs', () => {
  const css = [
    `/* url('/media/commented.png') */`,
    `.card {`,
    `  background: url('/media/paper.png?version=2#layer') center;`,
    `  border-image: url("./media/border%20one.png");`,
    `  mask: URL( media/icon.svg );`,
    `  list-style-image: Url( 'recolo-asset://media/%E6%97%A5%E6%9C%AC.png#top' );`,
    `  cursor: url(bare_cursor.png), auto;`,
    `  --escaped-quote: url('it\\'s.png');`,
    `  --comment-wrapped: url(/* c */ "commented_ok.png" /* c2 */ );`,
    `  --css-hex: url(/media/back\\67 round.png);`,
    `  --css-lit: url('/media/background\\.png');`,
    `  --css-space: url(/media/my\\ card\\ bg.png);`,
    `  --css-hex-pct: url('/media/back\\67 round%20v2.png?v=1#top');`,
    `  --css-frag: url(/media/background.png#test);`,
    `  --css-line-cont: url('/media/line\\\ncont.png');`,
    `}`,
    `@media (max-width: 600px) { .card { background: URL( "./media/narrow.png" ) } }`,
    `@font-face { font-family: Custom; src: url('font.woff2?v=1#iefix') format('woff2'), url(font.ttf); }`,
    `.card::after { content: "url(/media/in_double_string.png) \\"url(/media/still_string.png)\\""; }`,
    `.card::before { content: 'url(/media/in_single_string.png)'; }`,
    `.bad {`,
    `  a: my-url(non_boundary.png);`,
    `  b: _url(underscore_boundary.png);`,
    `  c: äurl(non_ascii_boundary.png);`,
    `  d: url(https://example.org/ext.png);`,
    `  e: url(http://example.org/ext2.png);`,
    `  f: url(//example.org/proto.png);`,
    `  g: url(data:image/png;base64,AAA);`,
    `  h: url(javascript:alert(1));`,
    `  i: url(vbscript:msgbox(1));`,
    `  j: url(file:///etc/passwd);`,
    `  k: url(../escape.png);`,
    `  l: url(./relative.png);`,
    `  m: url(/api/health);`,
    `  n: url(#local);`,
    `  o: url(?v=1);`,
    `  p: url('/media/%2e%2e%2fsecret.png');`,
    `  q: url('/media/bad%ZZ.png');`,
    `  r: url('/media/bad%2.png');`,
    `  s: url('/media/bad%FF.png');`,
    `  t: url('/media/a%252fb.png');`,
    `  u: url('/media/media/nested.png');`,
    `  v: url("a\\\\b.png");`,
    `  v2: url(/media/a\\\\b.png);`,
    `  v3: url(/media/a\\5c b.png);`,
    `  v4: url(\\68 ttps://example.org/ev.png);`,
    `  v5: url(https\\3a//example.org/ev.png);`,
    `  v6: url(/media/\\2e\\2e/secret.png);`,
    `  v7: url(/media/\\2e\\2e\\2f secret.png);`,
    `  v8: url(/media/\\25 2e\\25 2e\\25 2f secret.png);`,
    `  v9: url(/media/bad\\09 tab.png);`,
    `  v10: url(\\2f api\\2f x);`,
    `  v11: url(/media/unquoted\\\nnewline.png);`,
    `  w: url(two words.png);`,
    `  x: url("trailing.png" extra);`,
    `  y: url(/* url(inside_url_comment.png) */);`,
    `  z: url(foo.png/* url(inside_unquoted_comment.png) */);`,
    `}`,
    `/* unclosed comment url('/media/unclosed_comment.png')`,
  ].join('\n');
  const refs = noteTypeMedia({
    note_type: { css },
    templates: [{ qfmt: '[sound:clip.wav] {{Front}}', afmt: '<img src="tpl.png">{{Back}}' }],
  });
  assert.deepEqual(refs, [
    'media/tpl.png',
    'media/clip.wav',
    'media/paper.png',
    'media/border one.png',
    'media/icon.svg',
    'media/日本.png',
    'media/bare_cursor.png',
    "media/it's.png",
    'media/commented_ok.png',
    'media/background.png',
    'media/my card bg.png',
    'media/background v2.png',
    'media/linecont.png',
    'media/narrow.png',
    'media/font.woff2',
    'media/font.ttf',
  ]);
});

test('browser search handles dangling OR, excludes new cards from prop:due, and rejects invalid rated filters', async () => {
  const { rpc } = client('browser-dsl-edges');
  const { deck_uid } = await rpc('deck.create', { name: 'Search' });
  await rpc('editor.save_note', { deck_uid, field_values: ['Alpha', 'One'] });
  await rpc('editor.save_note', { deck_uid, field_values: ['Gamma', 'Two'] });
  assert.equal((await rpc('browser.query', { query: 'Alpha or' })).total, 1);
  assert.equal((await rpc('browser.query', { query: 'or Alpha' })).total, 1);
  assert.equal((await rpc('browser.query', { query: 'prop:due<=0' })).total, 0);
  const first = (await rpc('vault.state')).active_card;
  await rpc('review.commit', { card_uid: first.card_uid, rating: 3 });
  await rpc('browser.bulk', { action: 'set_due', days: 0, card_uids: [first.card_uid] });
  assert.equal((await rpc('browser.query', { query: 'prop:due<=0' })).total, 1);
  assert.equal((await rpc('browser.query', { query: 'rated:1' })).total, 1);
  assert.equal((await rpc('browser.query', { query: 'rated:1:3' })).total, 1);
  assert.equal((await rpc('browser.query', { query: 'rated:1:1' })).total, 0);
  assert.equal((await rpc('browser.query', { query: 'rated:1:bad' })).total, 0);
  assert.equal((await rpc('browser.query', { query: 'rated:1:0' })).total, 0);
});

test('stats validates period_days and computes calendar dates accurately for years below 100', async () => {
  const { rpc } = client('stats-edges');
  await rpc('stats.report', { period_days: 'abc' }, 400);
  const okZero = await rpc('stats.report', { period_days: 0 });
  assert.ok(okZero.daily.length >= 1);
  const cal = (await rpc('stats.report', { cal_year: 50, cal_month: 1 })).calendar_month;
  assert.equal(cal.year, 50);
  assert.equal(cal.month, 1);
  assert.ok(cal.cells.some(c => c.in_month && c.day_iso === '0050-01-01'));
});

test('Mustache conditional sections resolve field, special and cloze names case-insensitively', () => {
  const normal = {
    note_type: { kind: 'normal', name: 'Basic', css: '' },
    fields: [{ name: 'Front' }, { name: 'Back' }],
    templates: [{ ord: 0, name: 'Card 1', qfmt: '{{#back}}HAS_BACK{{/back}}{{^back}}NO_BACK{{/back}}{{#tags}}HAS_TAG{{/tags}}', afmt: '' }],
  };
  const withBack = render(normal, ['Q', 'Answer'], 'Deck', ['t1'], 0);
  assert.match(withBack.front_html, /HAS_BACK/);
  assert.doesNotMatch(withBack.front_html, /NO_BACK/);
  assert.match(withBack.front_html, /HAS_TAG/);
  const noBack = render(normal, ['Q', ''], 'Deck', [], 0);
  assert.match(noBack.front_html, /NO_BACK/);
  assert.doesNotMatch(noBack.front_html, /HAS_BACK|HAS_TAG/);

  const cloze = {
    note_type: { kind: 'cloze', name: 'Cloze', css: '' },
    fields: [{ name: 'Text' }],
    templates: [{ ord: 0, name: 'Cloze', qfmt: '{{#cloze:text}}ACTIVE{{/cloze:text}}{{^cloze:text}}INACTIVE{{/cloze:text}}', afmt: '' }],
  };
  assert.match(render(cloze, ['{{c1::One}}'], 'Deck', [], 1).front_html, /ACTIVE/);
  assert.match(render(cloze, ['{{c1::One}}'], 'Deck', [], 2).front_html, /INACTIVE/);
});

test('cloze parsing preserves nested LaTeX braces without premature closing', () => {
  const cloze = {
    note_type: { kind: 'cloze', name: 'Cloze', css: '' },
    fields: [{ name: 'Text' }],
    templates: [{ ord: 0, name: 'Cloze', qfmt: '{{cloze:Text}}<br>{{type:cloze:Text}}', afmt: '{{cloze:Text}}' }],
  };
  const rendered = render(cloze, ['Value: ${{c1::\\frac{1}{\\sqrt{2}}::ratio}}$'], 'Math', [], 1);
  assert.match(rendered.front_html, /\[ratio\]/);
  assert.doesNotMatch(rendered.front_html, /::ratio|sqrt/);
  assert.match(rendered.back_html, /\\frac\{1\}\{\\sqrt\{2\}\}/);
  assert.equal(rendered.type_answer_expected, '\\frac{1}{\\sqrt{2}}');

  const escapedClose = render(cloze, ['${{c1::\\text{a \\\\}}}$'], 'Math', [], 1);
  assert.match(escapedClose.front_html, /<span class="cloze">\[…\]<\/span>/);
  assert.doesNotMatch(escapedClose.front_html, /\{\{c1::/);
  assert.match(escapedClose.back_html, /<span class="cloze">\\text\{a \\\\\}<\/span>/);

  const escapedOpen = render(cloze, ['{{c1::a \\\\{b}}}'], 'Math', [], 1);
  assert.match(escapedOpen.front_html, /<span class="cloze">\[…\]<\/span>/);
  assert.doesNotMatch(escapedOpen.front_html, /<\/span>\}/);
  assert.match(escapedOpen.back_html, /<span class="cloze">a \\\{b\}<\/span>/);
});

test('soft-deleted notes and decks do not block media cleanup, backup, or restore while live refs stay strict', async () => {
  const { rpc, request, bytes } = client('soft-delete-backup');
  for (const name of ['keep.png', 'deleted-note.png', 'deleted-deck.png']) {
    assert.equal((await request('/api/upload/media', name, { 'X-Filename': name })).status, 200);
  }
  const keepDeck = await rpc('deck.create', { name: 'Keep' });
  const dropDeck = await rpc('deck.create', { name: 'Drop' });
  await rpc('editor.save_note', {
    deck_uid: keepDeck.deck_uid,
    field_values: ['<img src="keep.png">', 'Live'],
  });
  const doomed = await rpc('editor.save_note', {
    deck_uid: keepDeck.deck_uid,
    field_values: ['<img src="deleted-note.png">', 'Gone note'],
  });
  await rpc('editor.save_note', {
    deck_uid: dropDeck.deck_uid,
    field_values: ['<img src="deleted-deck.png">', 'Gone deck'],
  });
  await rpc('editor.delete_note', { note_uid: doomed.note_uid, expected_revision: doomed.revision });
  await rpc('deck.delete', { deck_uid: dropDeck.deck_uid });

  const audit = await rpc('media.check');
  assert.deepEqual(audit.missing_files, []);
  assert.deepEqual(audit.unused_files.sort(), ['media/deleted-deck.png', 'media/deleted-note.png']);
  const cleaned = await rpc('media.check', { delete_unused: true });
  assert.equal(cleaned.deleted_unused, 2);
  assert.equal(cleaned.total_files_on_disk, 1);

  const backup = await bytes('/api/download/backup');
  const files = unpack(gunzipSync(backup));
  const manifest = JSON.parse(new TextDecoder().decode(files.get('records/media/manifest.json')));
  assert.deepEqual(manifest.entries.map(e => e.rel_path), ['media/keep.png']);
  const snapshot = JSON.parse(new TextDecoder().decode(files.get('records/snapshot.json')));
  assert.equal(snapshot.notes.length, 3);

  const copy = client('soft-delete-backup-copy');
  assert.equal((await copy.request('/api/upload/backup', backup)).status, 200);
  assert.equal(await (await copy.request('/media/keep.png')).text(), 'keep.png');
  assert.equal((await copy.request('/api/download/backup')).status, 200);

  // Path traversal in a soft-deleted note's media_refs_json must still be rejected on restore.
  const badFiles = unpack(gunzipSync(backup));
  const badIdx = JSON.parse(new TextDecoder().decode(badFiles.get('backup.json')));
  const badSnap = JSON.parse(new TextDecoder().decode(badFiles.get('records/snapshot.json')));
  const deletedNote = badSnap.notes.find(n => n.deleted_at_ms != null);
  deletedNote.media_refs_json = JSON.stringify(['../escape.png']);
  const badSnapBytes = new TextEncoder().encode(JSON.stringify(badSnap));
  badFiles.set('records/snapshot.json', badSnapBytes);
  const snapEntry = badIdx.records.find(r => r.path === 'snapshot.json');
  Object.assign(snapEntry, { bytes: badSnapBytes.length, sha256: await hash(badSnapBytes) });
  badFiles.set('backup.json', new TextEncoder().encode(JSON.stringify(badIdx)));
  const badTar = new Uint8Array(await new Response(pack(badFiles, ['media'])).arrayBuffer());
  assert.equal((await copy.request('/api/upload/backup', badTar)).status, 400);

  // Live local notes with missing media must still fail backup export.
  const brokenLocal = client('live-local-missing');
  const localDeck = await brokenLocal.rpc('deck.create', { name: 'Local' });
  await brokenLocal.rpc('editor.save_note', {
    deck_uid: localDeck.deck_uid,
    field_values: ['Prompt [sound:missing-local.wav]', 'Answer'],
  });
  const localFail = await brokenLocal.request('/api/download/backup');
  assert.equal(localFail.status, 400);
  assert.equal((await localFail.json()).error.code, 'MISSING_MEDIA');
});

test('imported .apkg notes with missing media still back up and restore while catching real media loss', async () => {
  const source = client('apkg-missing-src');
  const { deck_uid } = await source.rpc('deck.create', { name: 'Shared' });
  const fields = ['<img src="present.png"> <img src="absent.png"> [sound:missing.wav]', 'Answer', ''];
  await source.rpc('editor.save_note', { deck_uid, field_values: fields });
  const pkg = unzipSync(await source.bytes('/api/download/apkg'));
  pkg.media = new TextEncoder().encode(JSON.stringify({ 0: 'present.png' }));
  pkg[0] = new TextEncoder().encode('real-image-bytes');
  const apkg = zipSync(pkg);

  const vault = client('apkg-missing-dst');
  const imp = await vault.request('/api/upload/apkg', apkg);
  assert.equal(imp.status, 200);
  assert.equal((await imp.json()).result.media_files_imported, 1);

  const audit = await vault.rpc('media.check');
  assert.deepEqual(audit.missing_files.sort(), ['media/absent.png', 'media/missing.wav']);
  assert.deepEqual(audit.unused_files, []);

  const backupRes = await vault.request('/api/download/backup');
  assert.equal(backupRes.status, 200);
  const backup = new Uint8Array(await backupRes.arrayBuffer());
  const files = unpack(gunzipSync(backup));
  const snapshot = JSON.parse(new TextDecoder().decode(files.get('records/snapshot.json')));
  assert.deepEqual(JSON.parse(snapshot.notes[0].fields_json), fields);
  assert.deepEqual(JSON.parse(snapshot.notes[0].media_refs_json), ['media/present.png']);
  const manifest = JSON.parse(new TextDecoder().decode(files.get('records/media/manifest.json')));
  assert.deepEqual(manifest.entries.map(e => e.rel_path), ['media/present.png']);

  const restored = client('apkg-missing-restored');
  assert.equal((await restored.request('/api/upload/backup', backup)).status, 200);
  assert.equal(await (await restored.request('/media/present.png')).text(), 'real-image-bytes');
  assert.equal((await restored.request('/api/download/backup')).status, 200);

  // Editing an imported .apkg note (without adding missing files) must not break backup.
  const active = (await restored.rpc('vault.state')).active_card;
  const loaded = await restored.rpc('editor.load_note', { note_uid: active.note_uid });
  await restored.rpc('editor.save_note', {
    note_uid: loaded.note_uid,
    expected_revision: loaded.revision,
    deck_uid: loaded.deck_uid,
    note_type_uid: loaded.note_type_uid,
    field_values: [loaded.field_values[0], 'Edited Answer'],
    tags: loaded.tags,
  });
  assert.equal((await restored.request('/api/download/backup')).status, 200);

  // Tampering a backup to drop present.png (which DID exist in the .apkg) must fail restore.
  const tampered = unpack(gunzipSync(backup));
  tampered.delete('media/present.png');
  const emptyManifest = new TextEncoder().encode(JSON.stringify({ entries: [] }));
  tampered.set('records/media/manifest.json', emptyManifest);
  const tIdx = JSON.parse(new TextDecoder().decode(tampered.get('backup.json')));
  tIdx.media = [];
  const mRec = tIdx.records.find(r => r.path === 'media/manifest.json');
  Object.assign(mRec, { bytes: emptyManifest.length, sha256: await hash(emptyManifest) });
  tampered.set('backup.json', new TextEncoder().encode(JSON.stringify(tIdx)));
  const tamperedTar = new Uint8Array(await new Response(pack(tampered, ['media'])).arrayBuffer());
  const badRestore = await restored.request('/api/upload/backup', tamperedTar);
  assert.equal(badRestore.status, 400);
  assert.equal((await badRestore.json()).error.code, 'MISSING_MEDIA');
});

test('equivalent Unicode media names survive cleanup, backup restore and Anki export', async () => {
  const source = client('unicode-media-source');
  const {deck_uid} = await source.rpc('deck.create',{name:'Unicode'});
  const name = 'café.png', stored = name.normalize('NFD');
  await source.rpc('editor.save_note',{deck_uid,field_values:[`<img src="${name}">`,'Answer']});
  const pkg = unzipSync(await source.bytes('/api/download/apkg'));
  pkg.media = new TextEncoder().encode(JSON.stringify({0:stored}));
  pkg[0] = new TextEncoder().encode('image-data');
  const vault = client('unicode-media-import');
  assert.equal((await vault.request('/api/upload/apkg',zipSync(pkg))).status,200);
  const backup = await vault.bytes('/api/download/backup');
  const audit = await vault.rpc('media.check',{delete_unused:true});
  assert.equal(audit.deleted_unused,0);
  assert.deepEqual(audit.missing_files,[]);
  const copy = client('unicode-media-restore');
  assert.equal((await copy.request('/api/upload/backup',backup)).status,200);
  assert.equal(await (await copy.request('/media/'+encodeURIComponent(name))).text(),'image-data');
  const exported = unzipSync(await copy.bytes('/api/download/apkg'));
  assert.deepEqual(exported[0],pkg[0]);
});
