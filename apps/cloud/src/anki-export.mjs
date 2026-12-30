import { zipSync } from 'fflate';
import { utf8 } from './storage.mjs';
import { inDeck } from './vault.mjs';
import { DAY } from './fsrs.mjs';
import { noteMedia, plain, noteTypeMedia } from './render.mjs';

// Portable Anki schema 11. The native importer and legacy Anki releases can
// both read this representation. Use full Recolo backups for exact memory.
const schema = `
 CREATE TABLE col(id INTEGER PRIMARY KEY,crt INTEGER,mod INTEGER,scm INTEGER,ver INTEGER,dty INTEGER,usn INTEGER,ls INTEGER,conf TEXT,models TEXT,decks TEXT,dconf TEXT,tags TEXT);
 CREATE TABLE notes(id INTEGER PRIMARY KEY,guid TEXT,mid INTEGER,mod INTEGER,usn INTEGER,tags TEXT,flds TEXT,sfld TEXT,csum INTEGER,flags INTEGER,data TEXT);
 CREATE TABLE cards(id INTEGER PRIMARY KEY,nid INTEGER,did INTEGER,ord INTEGER,mod INTEGER,usn INTEGER,type INTEGER,queue INTEGER,due INTEGER,ivl INTEGER,factor INTEGER,reps INTEGER,lapses INTEGER,left INTEGER,odue INTEGER,odid INTEGER,flags INTEGER,data TEXT);
 CREATE TABLE revlog(id INTEGER PRIMARY KEY,cid INTEGER,usn INTEGER,ease INTEGER,ivl INTEGER,lastIvl INTEGER,factor INTEGER,time INTEGER,type INTEGER);
 CREATE TABLE graves(usn INTEGER,oid INTEGER,type INTEGER);`;

// Assign IDs across the vault before filtering by deck. Reserve imported
// identities first so an earlier built-in cannot take the same ID.
function modelIds(types) {
  const ids = new Map(), used = new Set();
  const ordered = [...types.keys()].sort();
  for (const uid of ordered) {
    const id = types.get(uid).note_type.anki_mid;
    if (!Number.isSafeInteger(id) || id <= 0 || used.has(id)) continue;
    ids.set(uid,id);
    used.add(id);
  }
  let next = 1700000000000;
  for (const uid of ordered) {
    if (ids.has(uid)) continue;
    while (used.has(next)) next++;
    ids.set(uid,next++);
  }
  return ids;
}

function collection(db,ctx,prefix) {
  const seconds = Math.floor(ctx.now / 1000);
  const deckIds = new Map(), typeIds = modelIds(ctx.types), noteIds = new Map(), cardIds = new Map();
  const decks = {}, models = {}, refs = new Set();
  const cards = ctx.cards.filter(c => inDeck(ctx.decks.get(c.deck_uid).full_path,prefix));
  const notes = new Set(cards.map(c => c.note_uid));
  const usedTypes = new Set([...notes].map(id => ctx.notes.get(id).note_type_uid));
  for (const d of ctx.decks.values()) {
    if (!inDeck(d.full_path,prefix) && !inDeck(prefix,d.full_path)) continue;
    const id = deckIds.size + 1;
    deckIds.set(d.uid,id);
    decks[id] = {id,name:d.full_path,mod:seconds,usn:0,desc:'',dyn:0,collapsed:false,conf:1,
      extendNew:0,extendRev:0,newToday:[0,0],revToday:[0,0],lrnToday:[0,0],timeToday:[0,0]};
  }
  for (const type of ctx.types.values()) {
    const {note_type:t,fields,templates} = type;
    if (prefix && !usedTypes.has(t.uid)) continue;
    for (const path of noteTypeMedia(type)) refs.add(path);
    const id = typeIds.get(t.uid);
    models[id] = {id,name:t.name,type:Number(t.kind==='cloze'),mod:seconds,usn:0,sortf:t.sort_field_ord,did:1,css:t.css,
      flds:fields.map(f => ({name:f.name,ord:f.ord,sticky:f.sticky,rtl:f.rtl,font:'Arial',size:20,media:[]})),
      tmpls:templates.map(t => ({name:t.name,ord:t.ord,qfmt:t.qfmt,afmt:t.afmt,did:null,bqfmt:'',bafmt:''})),
      tags:[],vers:[],latexPre:'',latexPost:'',req:templates.map(t => [t.ord,'any',[0]])};
  }
  db.run(schema);
  db.run('BEGIN');
  db.run('INSERT INTO col VALUES (1,?,?,?,11,0,0,0,?,?,?,?,?)',
    [Math.floor(ctx.epoch*86400),ctx.now,ctx.now,'{}',JSON.stringify(models),JSON.stringify(decks),'{}','{}']);
  for (const id of notes) {
    const n = ctx.notes.get(id);
    const nid = ctx.now+noteIds.size;
    const fields = JSON.parse(n.fields_json);
    noteIds.set(id,nid);
    for (const path of noteMedia(n)) refs.add(path);
    db.run('INSERT INTO notes VALUES (?,?,?,?,0,?,?,?,0,0,?)',[nid,n.anki_guid || id,
      typeIds.get(n.note_type_uid),Math.floor(n.updated_at_ms/1000),' '+JSON.parse(n.tags_json).join(' ')+' ',
      fields.join('\x1f'),plain(fields[0]),'']);
  }
  for (const c of cards) {
    const id = ctx.now+cardIds.size;
    cardIds.set(c.uid,id);
    const isCloze = ctx.types.get(ctx.notes.get(c.note_uid).note_type_uid).note_type.kind === 'cloze';
    const queue = c.suspended ? -1 : ctx.buried(c) ? -2 : c.state === 3 ? 1 : c.state;
    const due = c.state === 2 ? c.due_day : c.state ? Math.floor(c.due_at_ms/1000) : cardIds.size;
    const ivl = c.last_review_ms ? Math.max(1,Math.round((c.due_at_ms-c.last_review_ms)/DAY)) : 0;
    db.run('INSERT INTO cards VALUES (?,?,?,?,?,0,?,?,?,?,2500,?,?,0,0,0,0,?)',
      [id,noteIds.get(c.note_uid),deckIds.get(c.deck_uid),c.ordinal-Number(isCloze),
        Math.floor(c.updated_at_ms/1000),c.state,queue,due,ivl,c.review_count,c.lapses,'']);
  }
  let stamp = 0;
  for (const e of ctx.events) {
    if (!cardIds.has(e.card_uid)) continue;
    stamp = Math.max(stamp+1,e.reviewed_at_ms);
    db.run('INSERT INTO revlog VALUES (?,?,0,?,1,?,2500,?,?)',
      [stamp,cardIds.get(e.card_uid),e.rating,Math.round(e.elapsed_days || 0),e.duration_ms,
        e.state_before === 2 ? 1 : e.state_before === 3 ? 2 : 0]);
  }
  db.run('COMMIT');
  return {bytes:db.export(),refs};
}

export async function exportPackage(SQL,ctx,io,prefix) {
  const db = new SQL.Database();
  let collectionData;
  try { collectionData = collection(db,ctx,prefix); }
  finally { db.close(); }
  const files = {'collection.anki2':collectionData.bytes}, media = {};
  let i = 0;
  for (const file of ctx.v.files) {
    if (!collectionData.refs.has(file.path)) continue;
    media[i] = file.path.slice(6);
    files[i++] = await io.read(file);
  }
  files.media = utf8.encode(JSON.stringify(media));
  return new Response(zipSync(files,{level:3}),{headers:{
    'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="recolo-export.apkg"',
  }});
}
