import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { unzipSync, zipSync } from 'fflate';
import initSqlJs from 'sql.js';
import { packDirectoryToTarGz, prepareUploadedBackupPath } from '../../web/backup-archive.mjs';
import { client } from './support.mjs';
import { readPackage } from '../src/anki-codec.mjs';
import { pack, unpack } from '../src/tar.mjs';
import { hash } from '../src/storage.mjs';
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

test('CSS-only note type media survive cleanup, scoped exports and native migration',async t => {
  const {rpc,bytes,request} = client('css-assets');
  const types = (await rpc('vault.state')).note_types;
  const basic = types.find(t=>t.name==='Basic').uid;
  const other = types.find(t=>t.name.startsWith('Basic (type')).uid;
  const css = `/* url('/media/unused.png') */
    .card { background: url('/media/paper.png?version=2#layer') center }
    @media (max-width: 600px) { .card { background: URL( "./media/narrow.png" ) } }
    .card::after { content:"url(/media/unused.png)"; mask: url(mark.png) }
    .card { --ignore: url(https://example.org/ignore.png); --icon: url(#local) }`;
  for (const name of ['paper.png','narrow.png','mark.png','other.png','unused.png']) {
    const data = new TextEncoder().encode(name);
    assert.equal((await request('/api/upload/media',data,{'X-Filename':name})).status,200);
  }
  for (const [name,note_type_uid,style] of [['Paper',basic,css],['Other',other,'.card{background:url(/media/other.png)}']]) {
    const {deck_uid} = await rpc('deck.create',{name});
    await rpc('editor.save_template',{note_type_uid,qfmt:'{{Front}}',afmt:'{{Back}}',css:style});
    await rpc('editor.save_note',{deck_uid,note_type_uid,field_values:[name,'Answer']});
  }
  const before = await rpc('media.check');
  assert.deepEqual(before.missing_files,[]);
  assert.deepEqual(before.unused_files,['media/unused.png']);
  assert.equal((await rpc('media.check',{delete_unused:true})).deleted_unused,1);
  const names = entries => entries.map(([name])=>name).sort();
  const expected = ['mark.png','narrow.png','paper.png'];
  const scoped = await bytes('/api/download/apkg?deck_prefix=Paper');
  assert.deepEqual(names(readPackage(scoped).media),expected);
  const copy = client('css-assets-copy');
  assert.equal((await copy.request('/api/upload/apkg',scoped)).status,200);
  assert.deepEqual((await copy.rpc('media.check')).missing_files,[]);
  assert.equal((await copy.rpc('media.check',{delete_unused:true})).deleted_unused,0);
  if (bin) {
    const root = await mkdtemp(join(tmpdir(),'recolo-css-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const path = await extractBackup(bytes,join(root,'cloud'));
    const output = join(root,'paper.apkg');
    const [,health] = native(join(root,'vault'),[
      ['backup.restore',{path}],['media.check',{delete_unused:true}],
      ['anki.export',{path:output,deck_prefix:'Paper'}]]);
    assert.equal(health.deleted_unused,0);
    assert.deepEqual(names(readPackage(await readFile(output)).media),expected);
  }
  await rpc('editor.save_template',{note_type_uid:basic,qfmt:'{{Front}}',afmt:'{{Back}}',css:''});
  assert.deepEqual((await rpc('media.check')).unused_files.sort(),expected.map(n=>'media/'+n));
});

test('separate deck exports keep distinct, repeatable Anki model IDs and preserve imported IDs',async t => {
  const {rpc,bytes} = client('scoped-models');
  const types = (await rpc('vault.state')).note_types;
  for (const [name,model,question] of [['Questions','Basic','Original term'],['Gaps','Cloze','Fill {{c1::gap}}']]) {
    const {deck_uid} = await rpc('deck.create',{name});
    await rpc('editor.save_note',{deck_uid,note_type_uid:types.find(t=>t.name===model).uid,field_values:[question,'Answer']});
  }
  const SQL = await initSqlJs();
  function models(pkg) {
    const input = readPackage(pkg);
    const db = new SQL.Database(input.db);
    try {
      if (input.modern) return Object.fromEntries(db.exec('SELECT name,id FROM notetypes')[0].values);
      const data = JSON.parse(db.exec('SELECT models FROM col')[0].values[0][0]);
      return Object.fromEntries(Object.values(data).map(m=>[m.name,m.id]));
    } finally { db.close(); }
  }
  const all = models(await bytes('/api/download/apkg'));
  const basic = await bytes('/api/download/apkg?deck_prefix=Questions');
  const cloze = await bytes('/api/download/apkg?deck_prefix=Gaps');
  assert.notEqual(all.Basic,all.Cloze);
  assert.deepEqual(models(basic),{Basic:all.Basic});
  assert.deepEqual(models(cloze),{Cloze:all.Cloze});
  // Supply an external model whose ID collides with the first generated
  // one. Its identity wins even if the built-ins precede it in the vault.
  const files = unzipSync(cloze);
  const db = new SQL.Database(files['collection.anki2']);
  try {
    const [m] = Object.values(JSON.parse(db.exec('SELECT models FROM col')[0].values[0][0]));
    Object.assign(m,{id:all.Basic,name:'External cloze'});
    db.run('UPDATE col SET models=?',[JSON.stringify({[m.id]:m})]);
    db.run('UPDATE notes SET mid=?',[m.id]);
    files['collection.anki2'] = db.export();
  } finally { db.close(); }
  const colliding = zipSync(files);
  const imported = client('imported-models');
  assert.equal((await imported.request('/api/upload/apkg',colliding)).status,200);
  const ids = models(await imported.bytes('/api/download/apkg'));
  assert.equal(ids['External cloze'],all.Basic);
  assert.equal(new Set(Object.values(ids)).size,types.length+1);
  assert.deepEqual(models(await imported.bytes('/api/download/apkg?deck_prefix=Gaps')),{'External cloze':all.Basic});
  if (bin) {
    const root = await mkdtemp(join(tmpdir(),'recolo-models-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const one = join(root,'questions.apkg'), two = join(root,'gaps.apkg');
    await writeFile(one,basic);
    await writeFile(two,cloze);
    const [,before,,after,gap] = native(join(root,'vault'),[
      ['anki.import',{path:one}],['vault.state',{deck_prefix:'Questions'}],['anki.import',{path:two}],
      ['vault.state',{deck_prefix:'Questions'}],['vault.state',{deck_prefix:'Gaps'}]]);
    assert.match(before.active_card.front_html,/Original term/);
    assert.equal(after.active_card.front_html,before.active_card.front_html);
    assert.match(gap.active_card.front_html,/Fill/);
    assert.doesNotMatch(gap.active_card.front_html,/\bgap\b/);

    // Verify native separate deck exports assign distinct, repeatable model IDs.
    const nativeSrc = join(root,'native-src');
    const [ns,qDeck,gDeck] = native(nativeSrc,[
      ['vault.state'],['deck.create',{name:'Questions'}],['deck.create',{name:'Gaps'}]]);
    const nativeBasicUid = ns.note_types.find(nt=>nt.name==='Basic').uid;
    const nativeClozeUid = ns.note_types.find(nt=>nt.name==='Cloze').uid;
    const nativeAllPath = join(root,'native-all.apkg');
    const nativeBasicPath = join(root,'native-basic.apkg');
    const nativeClozePath = join(root,'native-cloze.apkg');
    native(nativeSrc,[
      ['editor.save_note',{deck_uid:qDeck.deck_uid,note_type_uid:nativeBasicUid,field_values:['Original term','Answer']}],
      ['editor.save_note',{deck_uid:gDeck.deck_uid,note_type_uid:nativeClozeUid,field_values:['Fill {{c1::gap}}','Answer']}],
      ['anki.export',{path:nativeAllPath}],
      ['anki.export',{path:nativeBasicPath,deck_prefix:'Questions'}],
      ['anki.export',{path:nativeClozePath,deck_prefix:'Gaps'}]]);
    const nativeAll = models(await readFile(nativeAllPath));
    const nativeBasic = models(await readFile(nativeBasicPath));
    const nativeCloze = models(await readFile(nativeClozePath));
    assert.notEqual(nativeAll.Basic,nativeAll.Cloze);
    assert.deepEqual(nativeBasic,{Basic:nativeAll.Basic});
    assert.deepEqual(nativeCloze,{Cloze:nativeAll.Cloze});

    const [,nbefore,,nafter,ngap] = native(join(root,'native-reimport'),[
      ['anki.import',{path:nativeBasicPath}],['vault.state',{deck_prefix:'Questions'}],
      ['anki.import',{path:nativeClozePath}],
      ['vault.state',{deck_prefix:'Questions'}],['vault.state',{deck_prefix:'Gaps'}]]);
    assert.match(nbefore.active_card.front_html,/Original term/);
    assert.equal(nafter.active_card.front_html,nbefore.active_card.front_html);
    assert.match(ngap.active_card.front_html,/Fill/);
    assert.doesNotMatch(ngap.active_card.front_html,/\bgap\b/);

    // Verify native preserves colliding imported External cloze model ID.
    const collidingPath = join(root,'external-cloze.apkg');
    const collidingAllPath = join(root,'native-colliding-all.apkg');
    const collidingGapsPath = join(root,'native-colliding-gaps.apkg');
    await writeFile(collidingPath,colliding);
    const [,collidingState] = native(join(root,'native-colliding'),[
      ['anki.import',{path:collidingPath}],
      ['vault.state'],
      ['anki.export',{path:collidingAllPath}],
      ['anki.export',{path:collidingGapsPath,deck_prefix:'Gaps'}]]);
    const nativeCollidingIds = models(await readFile(collidingAllPath));
    assert.equal(collidingState.note_types.length,ns.note_types.length+1);
    assert.equal(Object.keys(nativeCollidingIds).length,collidingState.note_types.length);
    assert.equal(new Set(Object.values(nativeCollidingIds)).size,collidingState.note_types.length);
    assert.equal(nativeCollidingIds['External cloze'],all.Basic);
    assert.deepEqual(models(await readFile(collidingGapsPath)),{'External cloze':all.Basic});
  }
});

test('Anki revlog types determine learning, review and relearning history across days',async t => {
  const source = client('history-types-source');
  const {deck_uid} = await source.rpc('deck.create',{name:'Multi-step'});
  await source.rpc('editor.save_note',{deck_uid,field_values:['Prompt','Answer']});
  const files = unzipSync(await source.bytes('/api/download/apkg'));
  const SQL = await initSqlJs();
  const db = new SQL.Database(files['collection.anki2']);
  const day = 86400000;
  const start = (Math.floor(Date.now()/day)-10)*day + day/2;
  // The first Good does not graduate a multi-step learner. Type 4 is a
  // manual change, even if the source database contains a nonzero ease.
  const rows = [[0,3],[0,1],[1,1],[2,3],[2,1],[3,3],[4,2]];
  try {
    for (const [i,[type,ease]] of rows.entries()) {
      db.run('INSERT INTO revlog SELECT ?,id,0,?,1,1,2500,1000,? FROM cards',[start+i*day,ease,type]);
    }
    files['collection.anki2'] = db.export();
  } finally { db.close(); }
  const pkg = zipSync(files);
  const {request,bytes,rpc} = client('history-types');
  const imported = await request('/api/upload/apkg',pkg);
  assert.equal(imported.status,200);
  assert.equal((await imported.json()).result.replayed_events,6);
  const backup = unpack(gunzipSync(await bytes('/api/download/backup')));
  const events = new TextDecoder().decode(backup.get('records/review_events.jsonl')).trim().split('\n').map(s=>JSON.parse(s));
  assert.deepEqual(events.map(e=>e.state_before),[0,1,2,3,3,2]);
  assert.deepEqual(events.map(e=>e.is_first_review),[true,false,false,false,false,false]);
  assert.deepEqual(events.map(e=>e.elapsed_days),[null,1,1,1,1,1]);
  const [card] = JSON.parse(new TextDecoder().decode(backup.get('records/snapshot.json'))).cards;
  assert.equal(card.lapses,1);
  const report = await rpc('stats.report');
  assert.deepEqual(report.true_retention.find(r=>r.key==='all_time').all,{passed:1,total:2,pct:50});
  function exportedGrades(data) {
    const exported = new SQL.Database(readPackage(data).db);
    try {
      return exported.exec('SELECT type,ease FROM revlog ORDER BY id')[0].values;
    } finally { exported.close(); }
  }
  const grades = exportedGrades(await bytes('/api/download/apkg'));
  assert.deepEqual(grades,[[0,3],[0,1],[1,1],[2,3],[2,1],[1,3]]);

  // Restore and undo both replay the events from scratch. Walk back to
  // the failed learning step, checking every intervening transition.
  const detail = ['browser.card_detail',{card_uid:card.uid}];
  const steps = [detail];
  for (const e of events.slice(2).reverse()) steps.push(['review.undo',{expected_event_uid:e.event_uid}],detail);
  const expected = [[6,'review',1],[5,'relearning',1],[4,'review',1],[3,'relearning',1],[2,'learning',0]];
  const summarize = results => results.filter((_,i)=>steps[i]===detail).map(c=>[c.reps,c.state,c.lapses]);
  if (bin) {
    const root = await mkdtemp(join(tmpdir(),'recolo-revlog-types-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const path = join(root,'steps.apkg'), dest = join(root,'native-backup'), output = join(root,'reexport.apkg');
    await writeFile(path,pkg);
    const [,stats] = native(join(root,'vault'),[
      ['anki.import',{path}],['stats.report'],['backup.export',{path:dest}],
      ['anki.export',{path:output,include_scheduling:true}]]);
    const raw = await readFile(join(dest,'records/review_events.jsonl'),'utf8');
    assert.deepEqual(raw.trim().split('\n').map(s=>JSON.parse(s).state_before),events.map(e=>e.state_before));
    assert.deepEqual(stats.true_retention,report.true_retention);
    const snapshot = JSON.parse(await readFile(join(dest,'records/snapshot.json'),'utf8'));
    assert.equal(snapshot.cards[0].lapses,card.lapses);
    assert.deepEqual(exportedGrades(await readFile(output)),grades);

    const saved = await extractBackup(bytes,join(root,'cloud-backup'));
    const [, ...restored] = native(join(root,'restored'),[['backup.restore',{path:saved}],...steps]);
    assert.deepEqual(summarize(restored),expected);
  }
  const results = [];
  for (const step of steps) results.push(await rpc(...step));
  assert.deepEqual(summarize(results),expected);
});

test('history-free Anki schedules initialize FSRS-7 memory like Blood',{skip:!bin},async t => {
  const root = await mkdtemp(join(tmpdir(),'recolo-anki-schedule-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const source = client('anki-schedule-source');
  const {deck_uid} = await source.rpc('deck.create',{name:'Imported'});
  for (const name of ['Known','Suspended']) {
    await source.rpc('editor.save_note',{deck_uid,field_values:[name,'Answer']});
  }
  const files = unzipSync(await source.bytes('/api/download/apkg'));
  const SQL = await initSqlJs();
  const db = new SQL.Database(files['collection.anki2']);
  try {
    db.run('UPDATE cards SET type=2, queue=2, reps=12, ivl=100, lapses=2');
    db.run('UPDATE cards SET queue=-1, ivl=40000 WHERE id=(SELECT max(id) FROM cards)');
    assert.equal(db.exec('SELECT count(*) FROM revlog')[0].values[0][0],0);
    files['collection.anki2'] = db.export();
  } finally { db.close(); }
  const pkg = zipSync(files);
  const path = join(root,'schedule.apkg'), dir = join(root,'native');
  await writeFile(path,pkg);
  const [,nativeCards] = native(dir,[['anki.import',{path}],['browser.query']]);
  const {request,rpc,bytes} = client('anki-schedule');
  const uploaded = await request('/api/upload/apkg',pkg);
  assert.equal(uploaded.status,200);
  assert.equal((await uploaded.json()).result.replayed_events,0);
  const {rows} = await rpc('browser.query');
  assert.equal(rows.length,2);
  const backup = unpack(gunzipSync(await bytes('/api/download/backup')));
  const snapshot = JSON.parse(new TextDecoder().decode(backup.get('records/snapshot.json')));
  for (const row of rows) {
    const original = nativeCards.rows.find(c=>c.suspended===row.suspended);
    const card = snapshot.cards.find(c=>c.uid===row.card_uid);
    const days = row.suspended ? 36500 : 100;
    assert.equal(row.interval_days,days);
    assert.equal(row.fsrs_s,original.fsrs_s);
    assert.equal(row.fsrs_d,original.fsrs_d);
    assert.equal(row.interval_days,original.interval_days);
    assert.deepEqual([row.reps,row.lapses,card.fsrs_s,card.fsrs_s_fast,card.fsrs_d],[12,2,days,days,5]);
    assert.equal(card.fsrs_due_at_ms,card.due_at_ms);
    assert.equal(card.due_at_ms-card.last_review_ms,days*86400000);
    assert.equal(card.due_day-card.last_review_day,days);
  }
  const card_uid = rows.find(c=>!c.suspended).card_uid;
  const graded = await rpc('review.commit',{card_uid,rating:3});
  assert.equal(graded.decks[0].reviewed_today,1);
  assert.equal(graded.decks[0].new_today,0);
  const next = await rpc('browser.card_detail',{card_uid});
  assert.equal(next.reps,13);
  assert.ok(next.interval_days>30, 'Good must retain the imported 100-day memory');
  const nativeId = nativeCards.rows.find(c=>!c.suspended).card_uid;
  const [,nativeNext] = native(dir,[['review.commit',{card_uid:nativeId,rating:3}],
    ['browser.card_detail',{card_uid:nativeId}]]);
  assert.ok(Math.abs(nativeNext.interval_days-next.interval_days)<0.1,
    JSON.stringify([nativeNext.interval_days,next.interval_days]));
  // Only the latest grade has a fast undo snapshot. Earlier undos must start
  // from the schedule imported without revlogs, including after a restore.
  const second = await rpc('review.commit',{card_uid,rating:1});
  const afterTwo = await bytes('/api/download/backup');
  await rpc('review.undo',{expected_event_uid:second.undo_event_uid});
  const prior = await rpc('review.undo',{expected_event_uid:graded.undo_event_uid});
  assert.equal(prior.totals.events,0);
  const original = rows.find(c=>!c.suspended);
  const schedule = c=>[c.reps,c.lapses,c.stability,c.difficulty,c.due_at_ms,c.interval_days,c.state];
  assert.deepEqual(schedule(await rpc('browser.card_detail',{card_uid})),schedule(original));
  assert.ok(Math.abs(next.history[0].scheduled_days-next.interval_days)<0.001);
  const copy = client('anki-schedule-restored');
  assert.equal((await copy.request('/api/upload/backup',afterTwo)).status,200);
  await copy.rpc('review.undo',{expected_event_uid:second.undo_event_uid});
  assert.deepEqual(schedule(await copy.rpc('browser.card_detail',{card_uid})),schedule(next));
  await copy.rpc('review.undo',{expected_event_uid:graded.undo_event_uid});
  assert.deepEqual(schedule(await copy.rpc('browser.card_detail',{card_uid})),schedule(original));
  const extracted = await extractBackup(async()=>afterTwo,join(root,'with-imported-schedule'));
  const destination = join(root,'restored'), exported = join(root,'from-native');
  const detail = ['browser.card_detail',{card_uid}];
  const [,restored,both,suspended] = native(destination,[['backup.restore',{path:extracted}],['vault.state'],
    detail,['browser.card_detail',{card_uid:rows.find(c=>c.suspended).card_uid}],['backup.export',{path:exported}]]);
  assert.equal(restored.totals.events,2);
  assert.deepEqual([both.reps,both.lapses,both.state],[14,3,'relearning']);
  assert.deepEqual([suspended.reps,suspended.lapses,suspended.stability,suspended.suspended],[12,2,36500,true]);
  assert.equal(restored.decks[0].new_today,0);
  // Reopen the database to exercise persistent replay and both undo paths.
  const [,one,,none] = native(destination,[
    ['review.undo',{expected_event_uid:second.undo_event_uid}],detail,
    ['review.undo',{expected_event_uid:graded.undo_event_uid}],detail]);
  assert.equal(one.reps,13);
  assert.ok(Math.abs(one.stability-next.stability)<0.01);
  assert.ok(Math.abs(one.history[0].scheduled_days-next.history[0].scheduled_days)<0.1);
  assert.deepEqual(schedule(none),schedule(original));
  const tgz = join(root,'from-native.tar.gz');
  await packDirectoryToTarGz(exported,tgz);
  const back = client('native-schedule-reexport');
  assert.equal((await back.request('/api/upload/backup',await readFile(tgz))).status,200);
  await back.rpc('review.undo',{expected_event_uid:second.undo_event_uid});
  await back.rpc('review.undo',{expected_event_uid:graded.undo_event_uid});
  assert.deepEqual(schedule(await back.rpc(...detail)),schedule(original));
  // Even a checksum-consistent archive must not replace the vault with a
  // baseline that could overwrite a card's identity during a later undo.
  const invalid = unpack(gunzipSync(afterTwo));
  const index = JSON.parse(invalid.get('backup.json').toString());
  const record = index.records.find(r=>r.path==='review_events.jsonl');
  const events = invalid.get('records/'+record.path).toString().trim().split('\n').map(s=>JSON.parse(s));
  events[0].baseline.uid = 'wrong-card';
  const log = Buffer.from(events.map(e=>JSON.stringify(e)+'\n').join(''));
  invalid.set('records/'+record.path,log);
  Object.assign(record,{bytes:log.length,sha256:await hash(log)});
  invalid.set('backup.json',Buffer.from(JSON.stringify(index)));
  const bad = await new Response(pack(invalid,['media'])).arrayBuffer();
  const revision = await copy.revision();
  assert.equal((await copy.request('/api/upload/backup',bad)).status,400);
  assert.equal(await copy.revision(),revision);
  await rpc('browser.bulk',{action:'reset',card_uids:[card_uid]});
  const fresh = await rpc('review.commit',{card_uid,rating:3});
  const repeat = await rpc('review.commit',{card_uid,rating:3});
  await rpc('review.undo',{expected_event_uid:repeat.undo_event_uid});
  await rpc('review.undo',{expected_event_uid:fresh.undo_event_uid});
  const cleared = await rpc('browser.card_detail',{card_uid});
  assert.deepEqual([cleared.state,cleared.reps,cleared.stability],['new',0,null]);
});

test('restoring a removed cloze ordinal preserves its identity, history and native backup',{skip:!bin},async t => {
  const root = await mkdtemp(join(tmpdir(),'recolo-cloze-return-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {rpc,bytes} = client('cloze-return');
  const first = await rpc('deck.create',{name:'First'});
  const second = await rpc('deck.create',{name:'Second'});
  const both = ['{{c1::Alpha}} and {{c2::Beta}}',''];
  const {note_uid} = await rpc('editor.save_note',{deck_uid:first.deck_uid,field_values:both});
  const edit = field_values => rpc('editor.save_note',{note_uid,deck_uid:second.deck_uid,field_values});
  const find = async () => (await rpc('browser.query')).rows.find(c=>c.ordinal===2);
  const {card_uid} = await find();
  await rpc('review.commit',{card_uid,rating:3});
  await rpc('browser.bulk',{action:'suspend',card_uids:[card_uid]});
  const before = await find();
  const one = ['{{c1::Alpha}} only',''];
  assert.equal((await edit(one)).card_count,1);
  assert.equal(await find(),undefined);
  assert.equal((await edit(both)).card_count,2);
  const revived = await find();
  assert.equal(revived.card_uid,card_uid);
  assert.equal(revived.deck_uid,second.deck_uid);
  assert.deepEqual([revived.reps,revived.due_at_ms,revived.fsrs_s,revived.suspended],
    [1,before.due_at_ms,before.fsrs_s,true]);
  // A deliberate browser deletion must survive editing an unrelated field.
  await rpc('browser.bulk',{action:'delete',card_uids:[card_uid]});
  assert.equal((await edit([both[0],'changed'])).card_count,1);
  await edit(one);
  await edit(both);
  assert.equal((await find()).card_uid,card_uid);
  const path = await extractBackup(bytes,join(root,'backup'));
  const snapshot = JSON.parse(await readFile(join(path,'records/snapshot.json'),'utf8'));
  const matching = snapshot.cards.filter(c=>c.note_uid===note_uid && c.ordinal===2);
  assert.equal(matching.length,1);
  assert.equal(matching[0].due_at_ms,before.due_at_ms);
  const [,state,detail] = native(join(root,'vault'),[
    ['backup.restore',{path}],['vault.state'],['browser.card_detail',{card_uid}]]);
  assert.equal(state.totals.cards,2);
  assert.equal(detail.total_history,1);
  assert.equal(detail.deck_uid,second.deck_uid);
  assert.equal(detail.reps,1);
  // Native restore recomputes FSRS from the review with a float32 solver.
  assert.ok(Math.abs(detail.due_at_ms-before.due_at_ms)<2000);
  assert.ok(Math.abs(detail.stability-before.fsrs_s)<0.001);
  assert.equal(detail.suspended,true);
});

test('recreating a deleted branch reuses only the requested deck paths and restores in Blood',{skip:!bin},async t => {
  const root = await mkdtemp(join(tmpdir(),'recolo-deck-return-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {rpc,bytes} = client('deck-return');
  const name = 'Course::Term::Unit';
  const {deck_uid} = await rpc('deck.create',{name});
  await rpc('deck.create',{name:'Course::Other'});
  await rpc('deck.set_limits',{deck_uid,new_limit:7,review_limit:42});
  await rpc('editor.save_note',{deck_uid,field_values:['Retired','Answer']});
  const original = await rpc('vault.state');
  const parent = original.decks.find(d=>d.full_path==='Course');
  const old = new Map(original.decks.map(d=>[d.full_path,d.uid]));
  await rpc('review.commit',{card_uid:original.active_card.card_uid,rating:3});
  await rpc('deck.delete',{deck_uid:parent.uid});
  assert.equal((await rpc('vault.state')).totals.decks,0);
  const created = await rpc('deck.create',{name});
  assert.equal(created.deck_uid,deck_uid);
  const after = await rpc('vault.state');
  assert.equal(after.totals.decks,3);
  assert.equal(after.totals.notes,0);
  assert.equal(after.totals.cards,0);
  for (const d of after.decks) assert.equal(d.uid,old.get(d.full_path));
  const unit = after.decks.find(d=>d.uid===deck_uid);
  assert.deepEqual([unit.new_limit,unit.review_limit,unit.new_today],[7,42,1]);
  await rpc('editor.save_note',{deck_uid,field_values:['Active','Answer']});
  const path = await extractBackup(bytes,join(root,'backup'));
  const [,state,query] = native(join(root,'vault'),[
    ['backup.restore',{path}],['vault.state'],['browser.query']]);
  assert.equal(state.totals.decks,3);
  assert.equal(state.totals.notes,1);
  assert.equal(query.total,1);
  assert.equal(query.rows[0].deck_uid,deck_uid);
  assert.equal(query.rows[0].title,'Active');
});

test('backup restore rejects duplicate native keys even on deleted rows before replacing a vault',async () => {
  const {rpc,bytes,request,revision} = client('unique-keys');
  const {deck_uid} = await rpc('deck.create',{name:'Kept'});
  await rpc('editor.save_note',{deck_uid,field_values:['One','Two']});
  const before = await revision();
  const backup = await bytes('/api/download/backup');
  for (const table of ['decks','cards']) {
    const files = unpack(gunzipSync(backup));
    const index = JSON.parse(files.get('backup.json').toString());
    const record = index.records.find(r=>r.path==='snapshot.json');
    const snapshot = JSON.parse(files.get('records/snapshot.json').toString());
    snapshot[table].push({...snapshot[table][0],uid:crypto.randomUUID(),deleted_at_ms:Date.now()});
    const data = Buffer.from(JSON.stringify(snapshot));
    Object.assign(record,{bytes:data.length,sha256:await hash(data)});
    files.set('records/snapshot.json',data);
    files.set('backup.json',Buffer.from(JSON.stringify(index)));
    const bad = await new Response(pack(files,['media'])).arrayBuffer();
    const response = await request('/api/upload/backup',bad);
    assert.equal(response.status,400,table);
    assert.equal((await response.json()).error.code,'INVALID_BACKUP');
    assert.equal(await revision(),before);
  }
  assert.equal((await rpc('vault.state')).active_card.deck_uid,deck_uid);
});

test('optional hints survive native backup restore and Anki reimport without revealing answers',{skip:!bin},async t => {
  const root = await mkdtemp(join(tmpdir(),'recolo-hints-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {rpc,bytes} = client('native-hints');
  const {deck_uid} = await rpc('deck.create',{name:'Hints'});
  const {uid:note_type_uid} = (await rpc('vault.state')).note_types.find(t=>t.name==='Basic');
  await rpc('editor.save_template',{note_type_uid,qfmt:'{{Front}} {{hint:Back}}',afmt:'{{FrontSide}}<hr>{{Back}}'});
  await rpc('editor.save_note',{deck_uid,note_type_uid,field_values:['Capital of France','Paris']});
  const {card_uid} = (await rpc('vault.state')).active_card;
  function check({front_html,back_html}) {
    assert.match(front_html,/Capital of France/);
    assert.match(front_html,/<details class="recolo-hint"><summary>Show Back<\/summary>[\s\S]*?Paris[\s\S]*?<\/details>/);
    const withoutHints = html => html.replace(/<details\b[\s\S]*?<\/details>/g,'');
    assert.doesNotMatch(withoutHints(front_html),/Paris/);
    assert.match(withoutHints(back_html),/Paris/);
  }
  check(await rpc('review.render',{card_uid}));
  const path = await extractBackup(bytes,join(root,'backup'));
  const apkg = join(root,'hints.apkg');
  const [,restored] = native(join(root,'vault'),[
    ['backup.restore',{path}],['review.render',{card_uid}],['anki.export',{path:apkg,deck_prefix:'Hints'}]]);
  check(restored);
  const copy = client('hints-anki');
  assert.equal((await copy.request('/api/upload/apkg',await readFile(apkg))).status,200);
  check((await copy.rpc('vault.state')).active_card);
});

test('literal percent signs in Anki sound filenames survive cleanup, backup and export',async t => {
  const source = client('percent-audio-source');
  const {deck_uid} = await source.rpc('deck.create',{name:'Sounds'});
  const {uid:note_type_uid} = (await source.rpc('vault.state')).note_types.find(t=>t.name==='Basic');
  await source.rpc('editor.save_template',{note_type_uid,
    qfmt:'[sound:prompt%20one.wav] {{Front}} {{hint:Back}}',afmt:'{{FrontSide}}<hr>{{Back}}'});
  await source.rpc('editor.save_note',{deck_uid,note_type_uid,
    field_values:['[sound:clip%20one.wav][sound:clip one.wav]','[sound:hint%20one.wav]']});
  const files = unzipSync(await source.bytes('/api/download/apkg'));
  const names = ['clip%20one.wav','clip one.wav','prompt%20one.wav','hint%20one.wav'];
  files.media = new TextEncoder().encode(JSON.stringify({...names,4:'unused.wav'}));
  for (const [i,name] of [...names,'unused.wav'].entries()) files[i] = new TextEncoder().encode(name);
  const {request,rpc,bytes} = client('percent-audio-import');
  assert.equal((await request('/api/upload/apkg',zipSync(files))).status,200);
  const before = await rpc('media.check');
  assert.deepEqual(before.missing_files,[]);
  assert.deepEqual(before.unused_files,['media/unused.wav']);
  assert.equal((await rpc('media.check',{delete_unused:true})).deleted_unused,1);
  const card = (await rpc('vault.state')).active_card;
  assert.deepEqual(card.front_audio,['prompt%20one.wav','clip%20one.wav','clip one.wav']);
  assert.deepEqual(card.back_audio,['hint%20one.wav']);
  assert.match(card.front_html,/<audio src="\/media\/hint%2520one\.wav"/);
  for (const name of names) assert.equal(await (await request('/media/'+encodeURIComponent(name))).text(),name);
  const returned = unzipSync(await bytes('/api/download/apkg?deck_prefix=Sounds'));
  const manifest = JSON.parse(new TextDecoder().decode(returned.media));
  assert.deepEqual(Object.values(manifest).sort(),[...names].sort());
  for (const [i,name] of Object.entries(manifest)) assert.equal(new TextDecoder().decode(returned[i]),name);
  const copy = client('percent-audio-backup');
  assert.equal((await copy.request('/api/upload/backup',await bytes('/api/download/backup'))).status,200);
  assert.deepEqual((await copy.rpc('media.check')).missing_files,[]);
  if (bin) {
    const root = await mkdtemp(join(tmpdir(),'recolo-percent-audio-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const path = await extractBackup(bytes,join(root,'backup'));
    const [,rendered,cleaned] = native(join(root,'vault'),[
      ['backup.restore',{path}],['review.render',{card_uid:card.card_uid}],['media.check',{delete_unused:true}]]);
    assert.deepEqual(new Set([...rendered.front_audio,...rendered.back_audio]),new Set(names));
    assert.equal(cleaned.deleted_unused,0);
    for (const name of names) assert.equal(await readFile(join(root,'vault/media',name),'utf8'),name);
  }
});

test('a template-only audio prompt restores and plays on the same sides in Blood and the Worker',{skip:!bin},async t => {
  const root = await mkdtemp(join(tmpdir(),'recolo-template-audio-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {rpc,request,bytes} = client('native-template-sounds');
  const {deck_uid} = await rpc('deck.create',{name:'Dictation'});
  const {uid:note_type_uid} = (await rpc('vault.state')).note_types.find(t=>t.name==='Basic');
  const audio = demoChime();
  for (const name of ['prompt.wav','answer.wav','field.wav']) {
    assert.equal((await request('/api/upload/media',audio,{'X-Filename':name})).status,200);
  }
  await rpc('editor.save_template',{note_type_uid,
    qfmt:'{{#Back}}[SOUND: prompt.wav ]{{/Back}}[sound:prompt.wav][sound:../bad.wav]{{Front}}',
    afmt:'{{FrontSide}}<hr>[sound:answer.wav]{{Back}}[sound:field.wav][sound:https://example.org/no.wav]'});
  await rpc('editor.save_note',{deck_uid,note_type_uid,field_values:['','Answer [sound:field.wav]']});
  const {card_uid} = (await rpc('vault.state')).active_card;
  const rendered = await rpc('review.render',{card_uid});
  assert.deepEqual(rendered.front_audio,['prompt.wav']);
  assert.deepEqual(rendered.back_audio,['answer.wav','field.wav']);
  assert.doesNotMatch(rendered.front_html+rendered.back_html,/\[sound:/i);
  assert.deepEqual((await rpc('media.check')).missing_files,[]);
  const path = await extractBackup(bytes,join(root,'backup'));
  const apkg = join(root,'dictation.apkg');
  const [report,restored,health,exported] = native(join(root,'vault'),[
    ['backup.restore',{path}],['review.render',{card_uid}],['media.check'],
    ['anki.export',{path:apkg,deck_prefix:'Dictation'}]]);
  assert.equal(report.files,3);
  assert.deepEqual(restored.front_audio,rendered.front_audio);
  assert.deepEqual(restored.back_audio,rendered.back_audio);
  assert.deepEqual(await readFile(join(root,'vault/media/prompt.wav')),Buffer.from(audio));
  assert.deepEqual(health.unused_files,[]);
  assert.equal(exported.media_files_exported,3);
  const copy = client('template-sounds-back');
  const imported = await copy.request('/api/upload/apkg',await readFile(apkg));
  assert.equal(imported.status,200);
  const back = (await copy.rpc('vault.state')).active_card;
  assert.deepEqual(back.front_audio,rendered.front_audio);
  assert.deepEqual(back.back_audio,rendered.back_audio);
  assert.deepEqual(await copy.bytes('/media/prompt.wav'),audio);
});

test('escaped src attributes use the same filename in Anki, native and cloud backups',{skip:!bin},async t => {
  const root = await mkdtemp(join(tmpdir(),'recolo-field-entities-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const source = client('native-entity-source');
  const {deck_uid} = await source.rpc('deck.create',{name:'Figures'});
  await source.rpc('editor.save_note',{deck_uid,field_values:['<img src="A&amp;B.png">','<img src="A&#x26;B.png">']});
  const pkg = unzipSync(await source.bytes('/api/download/apkg'));
  pkg.media = new TextEncoder().encode('{"0":"A&B.png"}');
  pkg[0] = new TextEncoder().encode('diagram');
  const apkg = join(root,'figures.apkg'), backup = join(root,'native-backup');
  await writeFile(apkg,zipSync(pkg));
  const [,audit] = native(join(root,'source'),[
    ['anki.import',{path:apkg}],['media.check'],['backup.export',{path:backup}]]);
  assert.deepEqual(audit.missing_files,[]);
  assert.deepEqual(audit.unused_files,[]);
  const copy = client('native-entities');
  const archive = join(root,'native-backup.tar.gz');
  await packDirectoryToTarGz(backup,archive);
  assert.equal((await copy.request('/api/upload/backup',await readFile(archive))).status,200);
  assert.deepEqual((await copy.rpc('media.check')).missing_files,[]);
  const {card_uid} = (await copy.rpc('vault.state')).active_card;
  const path = await extractBackup(copy.bytes,join(root,'return'));
  const [,rendered,cleaned] = native(join(root,'restored'),[
    ['backup.restore',{path}],['review.render',{card_uid}],['media.check',{delete_unused:true}]]);
  assert.match(rendered.front_html,/src="recolo-asset:\/\/media\/A&amp;B\.png"/);
  assert.equal(cleaned.deleted_unused,0);
  assert.equal(await readFile(join(root,'restored/media/A&B.png'),'utf8'),'diagram');
});

test('native backup repairs legacy escaped references without changing the vault or masking literal files',{skip:!bin},async t => {
  const root = await mkdtemp(join(tmpdir(),'recolo-legacy-src-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir = join(root,'source'), media = join(dir,'media');
  const [{deck_uid}] = native(dir,[['deck.create',{name:'Old import'}]]);
  // Older imports recorded the HTML spelling before extracting the files.
  native(dir,[['editor.save_note',{deck_uid,field_values:['<img src="A&amp;B.png">','Original'],
    media_refs:['media/A&amp;B.png']}]]);
  await mkdir(media,{recursive:true});
  await writeFile(join(media,'A&B.png'),'diagram');
  const backup = join(root,'backup');
  const [audit] = native(dir,[['media.check'],['backup.export',{path:backup}]]);
  assert.deepEqual(audit.missing_files,[]);
  assert.deepEqual(audit.unused_files,[]);
  const refs = async path => JSON.parse(JSON.parse(await readFile(join(path,'records/snapshot.json'),'utf8')).notes[0].media_refs_json);
  assert.deepEqual(await refs(backup),['media/A&B.png']);
  const [,restored] = native(join(root,'copy'),[['backup.restore',{path:backup}],['media.check']]);
  assert.deepEqual(restored.missing_files,[]);
  await writeFile(join(media,'A&amp;B.png'),'separate file');
  const both = join(root,'both');
  const [kept] = native(dir,[['media.check',{delete_unused:true}],['backup.export',{path:both}]]);
  assert.equal(kept.deleted_unused,0);
  assert.deepEqual(await refs(both),['media/A&amp;B.png']);
  assert.equal(await readFile(join(both,'media/A&amp;B.png'),'utf8'),'separate file');
});

test('literal template images remain referenced through native restore and scoped export',{skip:!bin},async t => {
  const root = await mkdtemp(join(tmpdir(),'recolo-template-image-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {rpc,request,bytes} = client('native-template-images');
  const {deck_uid} = await rpc('deck.create',{name:'Images'});
  const {uid:note_type_uid} = (await rpc('vault.state')).note_types.find(t=>t.name==='Basic');
  for (const name of ['front.png','back.png','conditional.png','unused.png']) {
    assert.equal((await request('/api/upload/media',name,{'X-Filename':name})).status,200);
  }
  await rpc('editor.save_template',{note_type_uid,
    qfmt:'<img src="front.png" onerror="bad()">{{Front}}',
    afmt:'{{FrontSide}}<img src="back.png">{{^Back}}<img src="conditional.png">{{/Back}}{{Back}}'});
  await rpc('editor.save_note',{deck_uid,note_type_uid,field_values:['Question','Answer']});
  const {card_uid} = (await rpc('vault.state')).active_card;
  const path = await extractBackup(bytes,join(root,'backup'));
  const apkg = join(root,'images.apkg');
  const [,rendered,audit,cleaned,exported] = native(join(root,'vault'),[
    ['backup.restore',{path}],['review.render',{card_uid}],['media.check'],['media.check',{delete_unused:true}],
    ['anki.export',{path:apkg,deck_prefix:'Images'}]]);
  assert.match(rendered.front_html,/src="recolo-asset:\/\/media\/front\.png"/);
  assert.doesNotMatch(rendered.front_html,/onerror/);
  assert.deepEqual(audit.unused_files,['unused.png']);
  assert.equal(cleaned.deleted_unused,1);
  assert.equal(exported.media_files_exported,3);
  const copy = client('template-images-back');
  assert.equal((await copy.request('/api/upload/apkg',await readFile(apkg))).status,200);
  const card = (await copy.rpc('vault.state')).active_card;
  assert.match(card.front_html,/src="\/media\/front\.png"/);
  assert.match(card.back_html,/src="\/media\/back\.png"/);
  assert.doesNotMatch(card.back_html,/conditional\.png/);
  assert.deepEqual((await copy.rpc('media.check')).missing_files,[]);
});

test('Anki export maps relearning cards to queue 1 with Unix-second due while keeping negative queues',async t => {
  const {rpc,bytes} = client('anki-relearning-queue');
  const {deck_uid} = await rpc('deck.create',{name:'States'});
  const labels = ['New','Learning','Review','Relearning','SuspendedRelearning','BuriedRelearning'];
  for (const label of labels) await rpc('editor.save_note',{deck_uid,field_values:[label,'Answer']});
  const byTitle = Object.fromEntries((await rpc('browser.query',{})).rows.map(c=>[c.title,c.card_uid]));
  const rate = (label,rating) => rpc('review.commit',{card_uid:byTitle[label],rating});
  await rate('Learning',1);
  await rate('Review',3);
  for (const label of ['Relearning','SuspendedRelearning','BuriedRelearning']) {
    await rate(label,3);
    await rate(label,1);
  }
  await rpc('review.suspend',{card_uid:byTitle.SuspendedRelearning,suspended:true});
  await rpc('review.bury',{card_uid:byTitle.BuriedRelearning});

  const SQL = await initSqlJs();
  function readExport(pkg) {
    const db = new SQL.Database(readPackage(pkg).db);
    try {
      const [cards] = db.exec('SELECT n.flds,c.type,c.queue,c.due FROM cards c JOIN notes n ON n.id=c.nid');
      const revlogs = db.exec('SELECT count(*) FROM revlog')[0].values[0][0];
      return {
        revlogs,
        byFront: Object.fromEntries(cards.values.map(([flds,type,queue,due])=>[flds.split('\x1f')[0],{type,queue,due}])),
      };
    } finally { db.close(); }
  }
  const snapshotCards = snapshot => {
    const notes = new Map(snapshot.notes.map(n=>[n.uid,JSON.parse(n.fields_json)[0]]));
    return Object.fromEntries(snapshot.cards.map(c=>[notes.get(c.note_uid),c]));
  };
  const specs = [
    ['New',0,0,0],
    ['Learning',1,1,1],
    ['Review',2,2,2],
    ['Relearning',3,1,1],
    ['SuspendedRelearning',3,-1,-1],
    ['BuriedRelearning',3,-2,-3],
  ];
  const check = (exported,snap,nativeMode=false) => {
    assert.equal(Object.keys(exported.byFront).length,labels.length);
    for (const [label,state,cloudQueue,nativeQueue] of specs) {
      const card = snap[label], row = exported.byFront[label];
      assert.equal(card.state,state,label);
      assert.equal(row.type,state,label);
      assert.equal(row.queue,nativeMode ? nativeQueue : cloudQueue,label);
      if (state === 0) {
        assert.ok(Number.isInteger(row.due) && row.due >= 1 && row.due <= labels.length,label);
      } else if (state === 2) {
        assert.equal(row.due,card.due_day,label);
        assert.ok(row.due >= 0 && row.due < 1_000_000,label);
      } else {
        const dueSec = Math.floor(card.due_at_ms / 1000);
        assert.ok(dueSec > 1_700_000_000,label);
        assert.equal(row.due,dueSec,label);
      }
    }
  };

  const backup = unpack(gunzipSync(await bytes('/api/download/backup')));
  const cloudSnap = snapshotCards(JSON.parse(new TextDecoder().decode(backup.get('records/snapshot.json'))));
  const cloudExport = readExport(await bytes('/api/download/apkg'));
  check(cloudExport,cloudSnap,false);
  assert.equal(cloudExport.revlogs,8);

  if (bin) {
    const root = await mkdtemp(join(tmpdir(),'recolo-relearning-queue-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const path = await extractBackup(bytes,join(root,'cloud'));
    const nativeBackup = join(root,'native-backup');
    const scheduled = join(root,'scheduled.apkg');
    const unscheduled = join(root,'unscheduled.apkg');
    const details = labels.map(label=>['browser.card_detail',{card_uid:byTitle[label]}]);
    const [, ...results] = native(join(root,'vault'),[
      ['backup.restore',{path}],
      ...details,
      ['backup.export',{path:nativeBackup}],
      ['anki.export',{path:scheduled,include_scheduling:true}],
      ['anki.export',{path:unscheduled,include_scheduling:false}],
    ]);
    const nativeSnap = snapshotCards(JSON.parse(await readFile(join(nativeBackup,'records/snapshot.json'),'utf8')));
    const nativeScheduled = readExport(await readFile(scheduled));
    check(nativeScheduled,nativeSnap,true);
    assert.equal(nativeScheduled.revlogs,8);
    for (const [i,label] of labels.entries()) {
      const detail = results[i], row = nativeScheduled.byFront[label];
      if (row.type === 1 || row.type === 3) {
        assert.equal(row.due,Math.floor(detail.due_at_ms / 1000),label);
        const cloudDue = cloudExport.byFront[label].due;
        const tol = Math.max(2,Math.ceil(Math.abs(cloudDue - cloudSnap[label].last_review_ms / 1000) * 0.002));
        assert.ok(Math.abs(row.due - cloudDue) <= tol,`${label}: ${row.due} vs ${cloudDue}`);
      }
    }
    const nativeUnscheduled = readExport(await readFile(unscheduled));
    assert.equal(nativeUnscheduled.revlogs,0);
    assert.equal(Object.keys(nativeUnscheduled.byFront).length,labels.length);
    for (const row of Object.values(nativeUnscheduled.byFront)) {
      assert.equal(row.type,0);
      assert.equal(row.queue,0);
    }
    assert.deepEqual(
      Object.values(nativeUnscheduled.byFront).map(r=>r.due).sort((a,b)=>a-b),
      labels.map((_,i)=>i+1),
    );
  }
});
