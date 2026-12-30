import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { packDirectoryToTarGz, prepareUploadedBackupPath } from '../../web/backup-archive.mjs';
import { client } from './support.mjs';
import { pack, unpack } from '../src/tar.mjs';
import { context, freshVault, demoChime } from '../src/vault.mjs';
import { dispatch } from '../src/rpc.mjs';

const bin = process.env.RECOLO_BIN && resolve(process.env.RECOLO_BIN);

function native(dir,calls) {
  const run = spawnSync(bin,['--rpc','--vault',dir],{
    input:calls.map(([method,params={}],id)=>JSON.stringify({id,method,params})+'\n').join(''),
    encoding:'utf8',env:{...process.env,TZ:'UTC'},maxBuffer:4*1024*1024,
  });
  assert.equal(run.status,0,run.stderr);
  const replies = run.stdout.trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(replies.length,calls.length);
  return replies.map(reply => {
    assert.equal(reply.ok,true,JSON.stringify(reply.error));
    return reply.result;
  });
}

async function extractBackup(bytes,dir) {
  await mkdir(dir);
  const path = join(dir,'download.tar.gz');
  await writeFile(path,await bytes('/api/download/backup'));
  return prepareUploadedBackupPath(path,dir);
}

test('native ⇄ Worker contracts, including backup checksums, cloze ordinals and FSRS-7',{skip:!bin},async t => {
  const root = await mkdtemp(join(tmpdir(),'recolo-contract-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const backup = join(root,'backup'), apkg = join(root,'demo.apkg');
  const [seeded,original,stats] = native(join(root,'source'),[
    ['demo.seed'],['vault.state'],['stats.report'],['backup.export',{path:backup}],
    ['anki.export',{path:apkg,include_scheduling:true}],
  ]);
  const tgz = join(root,'native.tar.gz');
  await packDirectoryToTarGz(backup,tgz);
  const raw = await readFile(tgz);
  const files = unpack(gunzipSync(raw));
  const {request,rpc,bytes,revision} = client('migrate');
  const res = await request('/api/upload/backup',raw);
  assert.equal(res.status,200,await res.text());
  const restored = await rpc('vault.state');
  assert.deepEqual(restored.totals,original.totals);
  assert.equal(restored.active_card.card_uid,original.active_card.card_uid);
  assert.deepEqual(await bytes('/media/chime.wav'),new Uint8Array(await readFile(join(backup,'media/chime.wav'))));

  // Use the same snapshot and review instant. Native calculations use f32,
  // Worker calculations use double precision and a bisection solver.
  const now = Date.now();
  const v = freshVault(now,0);
  v.snapshot = JSON.parse(files.get('records/snapshot.json').toString());
  v.events = files.get('records/review_events.jsonl').toString().trim().split('\n').map(s => JSON.parse(s));
  const ctx = context(v,now,0);
  const report = dispatch(ctx,'stats.report',{});
  const {mean_retrievability_pct:actualMean,...bins} = report.histograms;
  const {mean_retrievability_pct:expectedMean,...nativeBins} = stats.histograms;
  assert.ok(Math.abs(actualMean-expectedMean) <= 0.11);
  assert.deepEqual({...report,histograms:bins},{...stats,histograms:nativeBins});
  for (const [i,p] of original.active_card.intervals.entries()) {
    const q = restored.active_card.intervals[i];
    assert.equal(q.rating,p.rating);
    assert.ok(Math.abs(q.secs-p.secs) < Math.max(1,p.secs*0.002),JSON.stringify([p,q]));
  }

  files.get('records/snapshot.json')[12] ^= 1;
  const corrupt = new Uint8Array(await new Response(pack(files)).arrayBuffer());
  assert.equal((await request('/api/upload/backup',corrupt)).status,400);
  assert.equal(await revision(),1);
  const card = restored.active_card;
  const graded = await rpc('review.commit',{card_uid:card.card_uid,expected_revision:card.revision,rating:3,duration_ms:4200});
  const back = await extractBackup(bytes,join(root,'from-cloud'));
  const [restoredReport,again] = native(join(root,'destination'),[['backup.restore',{path:back}],['vault.state']]);
  assert.equal(restoredReport.events,seeded.events+1);
  assert.deepEqual(again.totals,graded.totals);
  assert.equal(restoredReport.files,1);

  const anki = client('anki');
  const pkg = await readFile(apkg);
  const imported = await (await anki.request('/api/upload/apkg',pkg)).json();
  assert.deepEqual(imported.result,{notes_imported:15,cards_imported:19,notes_skipped_duplicate:0,
    media_files_imported:1,replayed_events:55});
  const repeated = await (await anki.request('/api/upload/apkg',pkg)).json();
  assert.equal(repeated.result.notes_skipped_duplicate,15);
  assert.equal((await anki.rpc('vault.state')).totals.events,55);
  const output = join(root,'portable.apkg');
  await writeFile(output,await anki.bytes('/api/download/apkg'));
  const [importedBack] = native(join(root,'anki'),[['anki.import',{path:output}]]);
  assert.deepEqual([importedBack.notes_imported,importedBack.cards_imported,importedBack.replayed_events,
    importedBack.media_files_imported],[15,19,55,1]);
  const subset = await anki.bytes('/api/download/apkg?deck_prefix='+encodeURIComponent('外语::日语'));
  const sample = client('subset');
  assert.equal((await sample.request('/api/upload/apkg',subset)).status,200);
  const decks = (await sample.rpc('vault.state')).decks;
  assert.deepEqual(decks.map(d=>d.full_path),['外语','外语::日语']);
});

test('notes, ratings, retractions and media created in a new cloud vault restore in Blood',{skip:!bin},async t => {
  const root = await mkdtemp(join(tmpdir(),'recolo-blank-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {rpc,request,bytes} = client('writer');
  const {deck_uid} = await rpc('deck.create',{name:'汉字::发音'});
  const audio = demoChime();
  const media = await (await request('/api/upload/media',audio,{'X-Filename':'test.wav'})).json();
  assert.equal(media.result.rel_path,'media/test.wav');
  const field_values = ['{{c1::音}}与{{c2::韵}} [sound:test.wav]','**读音**'];
  const {note_uid} = await rpc('editor.save_note',{deck_uid,field_values,tags:['学习::中文']});
  const first = (await rpc('vault.state')).active_card;
  const grade = card => rpc('review.commit',{card_uid:card.card_uid,expected_revision:card.revision,rating:4,duration_ms:3000});
  const graded = await grade(first);
  const undone = await rpc('review.undo',{expected_event_uid:graded.undo_event_uid});
  const current = await grade(undone.active_card);
  const back = await extractBackup(bytes,join(root,'backup'));
  const [restore,state,note] = native(join(root,'vault'),[
    ['backup.restore',{path:back}],['vault.state'],['editor.load_note',{note_uid}],
  ]);
  assert.equal(restore.files,1);
  assert.deepEqual(state.totals,current.totals);
  assert.equal(state.totals.events,1);
  assert.deepEqual(note.cloze_ordinals,[1,2]);
  assert.deepEqual(note.field_values,field_values);
  assert.deepEqual(await readFile(join(root,'vault/media/test.wav')),Buffer.from(audio));
});

test('Blood restores a partial reset and grades the same typed clozes as the Worker',{skip:!bin},async t => {
  const root = await mkdtemp(join(tmpdir(),'recolo-reset-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {rpc,bytes} = client('reset-and-restore');
  const {deck_uid} = await rpc('deck.create',{name:'Capital cities'});
  const type = (await rpc('vault.state')).note_types.find(t=>t.kind==='cloze');
  const format = '{{cloze:Text}}<br>{{type:cloze:Text}}';
  await rpc('editor.save_template',{note_type_uid:type.uid,qfmt:format,afmt:format});
  await rpc('editor.save_note',{deck_uid,note_type_uid:type.uid,field_values:[
    'In {{c1::France::country}}, visit {{c2::Paris}} or {{c2::Nice}}.', '']});
  const cards = (await rpc('browser.query',{})).rows;
  const [first,second] = cards.sort((a,b)=>a.ordinal-b.ordinal);
  const params = {card_uids:[first.card_uid]};
  const grade = card => rpc('review.commit',{card_uid:card.card_uid,rating:3});
  await grade(first);
  await rpc('browser.bulk',{...params,action:'set_due',days:0});
  await grade(first);
  await grade(second);
  await rpc('browser.bulk',{...params,action:'suspend'});
  await rpc('browser.bulk',{...params,action:'reset'});
  const current = await rpc('vault.state');
  const back = await extractBackup(bytes,join(root,'backup'));
  const checks = [{card_uid:first.card_uid,typed_answer:'France'},{card_uid:second.card_uid,typed_answer:'Paris, Nice'}];
  const [,state,stats,forgotten,...renders] = native(join(root,'vault'),[
    ['backup.restore',{path:back}],['vault.state'],['stats.report'],['browser.card_detail',{card_uid:first.card_uid}],
    ...checks.map(p=>['review.render',p]),
  ]);
  assert.deepEqual(state.totals,current.totals);
  assert.equal(state.totals.events,1);
  assert.equal(stats.today.reviews,1);
  assert.equal(forgotten.total_history,0);
  assert.equal(forgotten.suspended,true);
  for (const [i,p] of checks.entries()) {
    const cloud = await rpc('review.render',p);
    assert.equal(cloud.type_answer_expected,renders[i].type_answer_expected);
    assert.equal(cloud.exact_match,true);
    assert.equal(renders[i].exact_match,true);
  }
});
