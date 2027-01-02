import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { pack, unpack } from '../src/tar.mjs';
import { hash } from '../src/storage.mjs';
import { client } from './support.mjs';

test('health and static routes never grant access to a vault',async () => {
  const visitor = client();
  assert.equal((await (await visitor.request('/api/health')).json()).core.runtime,'sites');
  for (const path of ['/','/editor','/review','/statistics','/settings','/browser','/decks']) {
    const page = await visitor.request(path);
    assert.match(page.headers.get('content-security-policy'),/script-src 'self'/);
    assert.match(await page.text(),/data-runtime="sites"/);
  }
  await visitor.rpc('vault.state',{},401,{'X-Recolo-Client':'not-an-identity'});
  for (const path of ['/api/revision','/api/download/backup','/api/download/apkg','/media/chime.wav']) {
    assert.equal((await visitor.request(path)).status,401);
  }
  const {rpc,request} = client('guest');
  await rpc('vault.state',{},403,{origin:'https://other.test'});
  await rpc('deck.create',{name:'wrong origin'},403,{'sec-fetch-site':'same-site'});
  await rpc('anki.export',{path:'invalid'},403);
  await rpc('scheduler.import_gguf',{},403);
  assert.equal((await request('/api/rpc','{}',{'content-type':'text/plain'})).status,415);
  assert.equal((await request('/api/rpc','x'.repeat(524289),{'content-type':'application/json'})).status,413);
  assert.equal((await request('/.openai/hosting.json')).status,404);
});

test('first visit is empty, data and attachments stay scoped to Sites identity',async () => {
  const one = client('one'), two = client('two');
  const initial = await one.rpc('vault.state',{},200,{'X-Recolo-Zone':'28800'});
  assert.equal(initial.meta.tz_offset_s,28800);
  assert.equal(initial.can_seed_demo,true);
  assert.equal(initial.totals.cards,0);
  await one.rpc('demo.seed');
  const current = await one.rpc('vault.state');
  assert.deepEqual([current.totals.decks,current.totals.notes,current.totals.cards,current.totals.events],[7,15,19,55]);
  assert.equal(current.can_seed_demo,false);
  await one.rpc('demo.seed',{force:true},409);
  assert.equal((await two.rpc('vault.state')).totals.cards,0);
  assert.equal((await two.request('/media/chime.wav')).status,404);
  assert.equal((await one.bytes('/media/chime.wav')).length,15920);
  assert.equal((await one.request('/media/..%2Fvault')).status,403);
  assert.equal((await one.request('/media/chime.wav',undefined,{Range:'bytes=999999-'})).status,416);
  assert.equal(await one.revision(),1);
  assert.equal(await two.revision(),0);
});

test('competing writes preserve both decks and only grade a given revision once',async () => {
  const {rpc,request,revision} = client('race');
  const [d] = await Promise.all(['One','Two'].map(name=>rpc('deck.create',{name})));
  assert.equal((await rpc('vault.state')).totals.decks,2);
  const n = await rpc('editor.save_note',{deck_uid:d.deck_uid,field_values:['A {{c1::first}} and {{c2::second}}','B']});
  const state = await rpc('vault.state');
  assert.equal(n.card_count,2);
  const card = state.active_card;
  assert.ok(card.front_html.includes('cloze'));
  const body = JSON.stringify({method:'review.commit',params:{card_uid:card.card_uid,expected_revision:card.revision,rating:3}});
  const replies = await Promise.all([1,2].map(()=>request('/api/rpc',body,{'Content-Type':'application/json'})));
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
  assert.equal((await replies.find(r=>r.status===409).json()).error.code,'STALE_REVIEW');
  const graded = await rpc('vault.state');
  assert.equal(graded.totals.events,1);
  assert.equal(await revision(),4);
  const after = await rpc('review.undo',{expected_event_uid:graded.undo_event_uid});
  assert.equal(after.totals.events,0);
  await rpc('review.undo',{expected_event_uid:graded.undo_event_uid},409);
  assert.equal(await revision(),5);
});

test('an edit invalidates old drafts and grades even across template changes',async () => {
  const {rpc} = client('editor');
  const d = await rpc('deck.create',{name:'Topic::Unit'});
  const p = {deck_uid:d.deck_uid,field_values:['Before','A'],tags:['cohort::a']};
  const n = await rpc('editor.save_note',p);
  const a = await rpc('vault.state');
  const draft = {...p,note_uid:n.note_uid,expected_revision:n.revision,field_values:['After','B']};
  await rpc('editor.save_note',draft);
  assert.equal((await rpc('editor.save_note',draft,409)).code,'STALE_NOTE');
  await rpc('review.commit',{card_uid:a.active_card.card_uid,expected_revision:a.active_card.revision,rating:2},409);
  const b = await rpc('vault.state');
  const t = b.note_types[0];
  const template = {note_type_uid:t.uid,qfmt:'{{Front}}!',afmt:'{{Back}}',expected_revision:t.revision};
  await rpc('editor.save_template',template);
  await rpc('editor.save_template',template,409);
  await rpc('review.commit',{card_uid:b.active_card.card_uid,expected_revision:b.active_card.revision,rating:4},409);
  const found = await rpc('browser.query',{query:'deck:Topic (tag:cohort or is:due) -is:suspended After'});
  assert.equal(found.total,1);
  assert.equal(found.rows[0].title,'After');
  const preview = await rpc('editor.preview',{note_type_uid:t.uid,field_values:['<script>evil</script>','OK']});
  assert.doesNotMatch(preview.front_html,/<script>/);
});

test('R2 uploads deduplicate content, check byte ranges and isolate media cleanup',async () => {
  const {rpc,request,revision} = client('uploads');
  const upload = async s => (await (await request('/api/upload/media',s,{'X-Filename':'clip.wav'})).json()).result;
  const f = await upload('sound-1');
  assert.equal(f.deduplicated,false);
  assert.equal((await upload('sound-1')).deduplicated,true);
  const g = await upload('sound-2');
  assert.notEqual(g.url,f.url);
  const r = await request(f.url,undefined,{Range:'bytes=-3'});
  assert.equal(r.status,206);
  assert.equal(await r.text(),'d-1');
  assert.equal((await client('stranger').request(g.url)).status,404);
  const deck = await rpc('deck.create',{name:'Audio'});
  await rpc('editor.save_note',{deck_uid:deck.deck_uid,field_values:['Listen [sound:clip.wav]','OK']});
  const start = await revision();
  assert.deepEqual((await rpc('media.check')).unused_files,[g.rel_path]);
  assert.equal(await revision(),start);
  const cleaned = await rpc('media.check',{delete_unused:true});
  assert.equal(cleaned.deleted_unused,1);
  assert.equal(cleaned.total_files_on_disk,1);
  assert.deepEqual(cleaned.unused_files,[]);
  assert.equal(await revision(),start+1);
  assert.equal((await request(g.url)).status,404);
  assert.equal(await (await request(f.url)).text(),'sound-1');
});

test('a corrupt backup or restore racing another write cannot replace the live vault',async () => {
  const {rpc,request,bytes,revision} = client('restore');
  await rpc('demo.seed');
  const before = await rpc('vault.state');
  const backup = await bytes('/api/download/backup');
  const expected = await revision();
  await rpc('deck.create',{name:'After'});
  const obsolete = await request('/api/upload/backup',backup,{'X-Recolo-Revision':String(expected)});
  assert.equal(obsolete.status,409);
  const truncated = await request('/api/upload/backup',backup.slice(0,128));
  assert.equal(truncated.status,400);
  assert.equal((await rpc('vault.state')).totals.decks,8);
  assert.equal(await revision(),expected+1);
  assert.equal((await request('/api/upload/backup',backup)).status,200);
  const restored = await rpc('vault.state');
  assert.equal(restored.totals.decks,7);
  assert.notEqual(restored.active_card.revision,before.active_card.revision);
  await rpc('review.commit',{card_uid:before.active_card.card_uid,rating:3,expected_revision:before.active_card.revision},409);
  assert.equal((await bytes('/media/chime.wav')).length,15920);
});

test('case-only upload collisions preserve original paths and round-trip through a full backup',async () => {
  const owner = client('case-media');
  async function upload(name,body) {
    const res = await owner.request('/api/upload/media',body,{'X-Filename':name});
    assert.equal(res.status,200);
    return (await res.json()).result;
  }
  const first = await upload('Photo.png','original');
  const alias = await upload('photo.png','original');
  assert.equal(alias.deduplicated,true);
  assert.equal(alias.rel_path,first.rel_path);
  assert.equal(alias.url,first.url);
  const second = await upload('photo.png','other');
  assert.notEqual(second.rel_path.toLowerCase(),first.rel_path.toLowerCase());
  assert.equal((await upload('PHOTO.PNG','other')).rel_path,second.rel_path);
  assert.equal((await owner.rpc('media.check')).total_files_on_disk,2);
  const {deck_uid} = await owner.rpc('deck.create',{name:'Media'});
  await owner.rpc('editor.save_note',{deck_uid,field_values:[`![](${first.url})`,`![](${second.url})`]});
  const copy = client('case-media-restored');
  assert.equal((await copy.request('/api/upload/backup',await owner.bytes('/api/download/backup'))).status,200);
  assert.equal(await (await copy.request(first.url)).text(),'original');
  assert.equal(await (await copy.request(second.url)).text(),'other');
  const checked = await copy.rpc('media.check',{delete_unused:true});
  assert.deepEqual(checked.missing_files,[]);
  assert.equal(checked.deleted_unused,0);
});

test('renaming a deck moves its deleted descendants and rejects reserved destination paths',async () => {
  const {rpc,revision,bytes} = client('deck-rename-deleted');
  const root = await rpc('deck.create',{name:'Start'});
  const child = await rpc('deck.create',{name:'Start::Child'});
  await rpc('deck.delete',{deck_uid:child.deck_uid});
  await rpc('deck.rename',{deck_uid:root.deck_uid,name:'New::Parent'});
  const copy = client('deck-renamed-backup');
  assert.equal((await copy.request('/api/upload/backup',await bytes('/api/download/backup'))).status,200);
  const recreated = await rpc('deck.create',{name:'New::Parent::Child'});
  assert.equal(recreated.deck_uid,child.deck_uid);
  const reserved = await rpc('deck.create',{name:'Archive'});
  await rpc('deck.delete',{deck_uid:reserved.deck_uid});
  const another = await rpc('deck.create',{name:'Separate'});
  const before = await revision();
  await rpc('deck.rename',{deck_uid:another.deck_uid,name:'Archive'},409);
  assert.equal(await revision(),before);
  assert.equal((await rpc('deck.create',{name:'Archive'})).deck_uid,reserved.deck_uid);
});

test('backup restore rejects non-finite JSON numbers (1e309) and media uploads sanitize dot-dot stems',async () => {
  const owner = client('finite-and-dots');
  await owner.rpc('demo.seed');
  const raw = await owner.bytes('/api/download/backup');
  const files = unpack(gunzipSync(raw));
  const snapText = new TextDecoder().decode(files.get('records/snapshot.json'));
  const poisoned = snapText.replace(/"max_interval_days":\s*\d+/, '"max_interval_days":1e309');
  assert.notEqual(poisoned, snapText);
  const snapBytes = new TextEncoder().encode(poisoned);
  files.set('records/snapshot.json', snapBytes);
  const index = JSON.parse(new TextDecoder().decode(files.get('backup.json')));
  const rec = index.records.find(r => r.path === 'snapshot.json');
  rec.bytes = snapBytes.length;
  rec.sha256 = await hash(snapBytes);
  files.set('backup.json', new TextEncoder().encode(JSON.stringify(index)));
  const archive = new Uint8Array(await new Response(pack(files, ['media'])).arrayBuffer());
  const restoreRes = await owner.request('/api/upload/backup', archive);
  assert.equal(restoreRes.status, 400);
  assert.equal((await restoreRes.json()).error.code, 'INVALID_BACKUP');

  for (const name of ['foo..bar.wav', 'clip..wav']) {
    const up = await owner.request('/api/upload/media', 'audio-' + name, { 'X-Filename': name });
    assert.equal(up.status, 200);
    const body = (await up.json()).result;
    assert.ok(!body.filename.includes('..'), body.filename);
    assert.equal(await (await owner.request(body.url)).text(), 'audio-' + name);
  }
});
