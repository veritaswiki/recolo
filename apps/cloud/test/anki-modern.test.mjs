import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync } from 'fflate';
import initSqlJs from 'sql.js';
import { client } from './support.mjs';
import { readPackage } from '../src/anki-codec.mjs';
import { normalizeUnicase } from '../src/anki.mjs';
import { limits } from '../src/storage.mjs';

const utf8 = new TextEncoder();

function varint(n) {
  const out = [];
  let v = BigInt(n);
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}

function ld(field, bytes) {
  return [...varint((field << 3) | 2), ...varint(bytes.length), ...bytes];
}

function ufield(field, n) {
  return [...varint((field << 3) | 0), ...varint(n)];
}

function sfield(field, s) {
  return ld(field, utf8.encode(s));
}

function concatBytes(parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}

function zstdHeader({ windowDescriptor = 0x58, single = false, fcs = null } = {}) {
  let flag = 0;
  const fcsBytes = [];
  if (single) {
    flag |= 0x20;
    const size = fcs ?? 0;
    if (size < 256) {
      fcsBytes.push(size);
    } else if (size <= 65791) {
      flag |= 0x40;
      const v = size - 256;
      fcsBytes.push(v & 0xff, (v >> 8) & 0xff);
    } else {
      flag |= 0x80;
      fcsBytes.push(size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff);
    }
  } else if (fcs != null) {
    if (fcs >= 256 && fcs <= 65791) {
      flag |= 0x40;
      const v = fcs - 256;
      fcsBytes.push(v & 0xff, (v >> 8) & 0xff);
    } else {
      flag |= 0x80;
      fcsBytes.push(fcs & 0xff, (fcs >> 8) & 0xff, (fcs >> 16) & 0xff, (fcs >>> 24) & 0xff);
    }
  }
  const head = [0x28, 0xb5, 0x2f, 0xfd, flag];
  if (!single) head.push(windowDescriptor);
  head.push(...fcsBytes);
  return new Uint8Array(head);
}

// Builds a valid single-frame Zstd stream using raw blocks (type 0).
function zstdRawFrame(payload, opts = {}) {
  const maxBlock = opts.maxBlock ?? 65536;
  const fcs = opts.fcs !== undefined ? opts.fcs : (opts.includeSize ? payload.length : null);
  const parts = [zstdHeader({ ...opts, fcs })];
  let offset = 0;
  do {
    const end = Math.min(payload.length, offset + maxBlock);
    const chunk = payload.subarray(offset, end);
    const last = end === payload.length ? 1 : 0;
    const bits = last | (0 << 1) | (chunk.length << 3);
    parts.push(new Uint8Array([bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff]), chunk);
    offset = end;
  } while (offset < payload.length);
  return concatBytes(parts);
}

// Builds a valid single-frame Zstd stream using RLE blocks (type 1).
function zstdRleFrame(byte, count, { windowDescriptor = 0x58, blockSize = 65536, single = false, fcs = null } = {}) {
  const parts = [zstdHeader({ windowDescriptor, single, fcs })];
  let left = count;
  do {
    const n = Math.min(left, blockSize);
    left -= n;
    const last = left === 0 ? 1 : 0;
    const bits = last | (1 << 1) | (n << 3);
    parts.push(new Uint8Array([bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, byte]));
  } while (left > 0);
  return concatBytes(parts);
}

function encodeMediaManifest(items) {
  const out = [];
  for (const [name, bytes] of items) {
    out.push(...ld(1, [...sfield(1, name), ...ufield(2, bytes.length)]));
  }
  return new Uint8Array(out);
}

async function buildModernDb(SQL, { noteMid = 1001, includeNotetype = true, front = 'Prompt', back = 'Answer', dangling = true } = {}) {
  const db = new SQL.Database();
  try {
    db.run(`
      CREATE TABLE notetypes(id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE, mtime_secs INTEGER, usn INTEGER, config BLOB);
      CREATE TABLE fields(ntid INTEGER, ord INTEGER, name TEXT COLLATE NOCASE, config BLOB, PRIMARY KEY(ntid, ord)) WITHOUT ROWID;
      CREATE TABLE templates(ntid INTEGER, ord INTEGER, name TEXT COLLATE NOCASE, mtime_secs INTEGER, usn INTEGER, config BLOB, PRIMARY KEY(ntid, ord)) WITHOUT ROWID;
      CREATE TABLE tags(tag TEXT PRIMARY KEY COLLATE NOCASE, usn INTEGER, collapsed INTEGER) WITHOUT ROWID;
      CREATE TABLE decks(id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE, mtime_secs INTEGER, usn INTEGER, common BLOB, kind BLOB);
      CREATE TABLE deck_config(id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE, mtime_secs INTEGER, usn INTEGER, config BLOB);
      CREATE TABLE notes(id INTEGER PRIMARY KEY, guid TEXT, mid INTEGER, mod INTEGER, usn INTEGER, tags TEXT, flds TEXT, sfld TEXT, csum INTEGER, flags INTEGER, data TEXT);
      CREATE TABLE cards(id INTEGER PRIMARY KEY, nid INTEGER, did INTEGER, ord INTEGER, mod INTEGER, usn INTEGER, type INTEGER, queue INTEGER, due INTEGER, ivl INTEGER, factor INTEGER, reps INTEGER, lapses INTEGER, left INTEGER, odue INTEGER, odid INTEGER, flags INTEGER, data TEXT);
      CREATE TABLE revlog(id INTEGER PRIMARY KEY, cid INTEGER, usn INTEGER, ease INTEGER, ivl INTEGER, lastIvl INTEGER, factor INTEGER, time INTEGER, type INTEGER);
    `);
    const ntCfg = new Uint8Array([...ufield(1, 0), ...sfield(3, '.card{font-size:16px}')]);
    const tmplCfg = new Uint8Array([...sfield(1, '{{Front}}'), ...sfield(2, '{{FrontSide}}<hr>{{Back}}')]);
    if (includeNotetype) {
      db.run('INSERT INTO notetypes VALUES (1001,?,?,?,?)', ['Basic', 0, 0, ntCfg]);
    }
    db.run('INSERT INTO fields VALUES (1001,0,?,?)', ['Front', new Uint8Array()]);
    db.run('INSERT INTO fields VALUES (1001,1,?,?)', ['Back', new Uint8Array()]);
    db.run('INSERT INTO templates VALUES (1001,0,?,?,?,?)', ['Card 1', 0, 0, tmplCfg]);
    if (dangling) {
      db.run('INSERT INTO fields VALUES (999999,0,?,?)', ['OrphanField', new Uint8Array()]);
      db.run('INSERT INTO templates VALUES (999999,0,?,?,?,?)', ['OrphanCard', 0, 0, tmplCfg]);
    }
    db.run('INSERT INTO decks VALUES (1,?,?,?,?,?)', ['SQLite\x1fCollation', 0, 0, new Uint8Array(), new Uint8Array()]);
    db.run('INSERT INTO deck_config VALUES (1,?,?,?,?)', ['Default', 0, 0, new Uint8Array()]);
    db.run('INSERT INTO notes VALUES (10,?,?,0,0,?,?,?,?,0,?)', [
      'guid-modern-1', noteMid, ' sqlite ', `${front}\x1f${back}`, front, 0, '',
    ]);
    db.run('INSERT INTO cards VALUES (20,10,1,0,0,0,0,0,1,0,0,0,0,0,0,0,0,?)', ['']);
    db.run('PRAGMA writable_schema=ON;');
    try {
      db.run("UPDATE sqlite_master SET sql = replace(sql, 'COLLATE NOCASE', 'COLLATE unicase') WHERE sql IS NOT NULL");
    } finally {
      db.run('PRAGMA writable_schema=RESET;');
    }
    return db.export();
  } finally {
    db.close();
  }
}

test('modern .apkg without Frame_Content_Size, with COLLATE unicase, WITHOUT ROWID, dangling rows and literal field text', async () => {
  const SQL = await initSqlJs();
  const front = 'Explain COLLATE unicase in SQLite';
  const back = 'CREATE TABLE t(a TEXT COLLATE unicase)';
  const dbBytes = await buildModernDb(SQL, { front, back, dangling: true });

  // Confirm sql.js itself rejects querying the raw schema without normalization.
  const probe = new SQL.Database(dbBytes);
  try {
    assert.throws(() => probe.exec('SELECT name FROM fields ORDER BY name'), /unicase/i);
  } finally {
    probe.close();
  }

  const audio = utf8.encode('synthetic-wav-bytes');
  const manifest = encodeMediaManifest([['clip.wav', audio]]);
  const pkg = zipSync({
    meta: new Uint8Array([0x08, 0x03]),
    'collection.anki21b': zstdRawFrame(dbBytes, { windowDescriptor: 0x58, single: false, includeSize: false }),
    media: zstdRawFrame(manifest, { windowDescriptor: 0x58, single: false, includeSize: false }),
    '0': zstdRawFrame(audio, { windowDescriptor: 0x58, single: false, includeSize: false }),
  });
  const snapshot = pkg.slice();

  const { request, rpc, bytes } = client('anki-modern-unicase');
  const res = await request('/api/upload/apkg', pkg);
  assert.equal(res.status, 200);
  const imported = await res.json();
  assert.deepEqual(imported.result, {
    notes_imported: 1,
    cards_imported: 1,
    notes_skipped_duplicate: 0,
    media_files_imported: 1,
    replayed_events: 0,
  });
  assert.deepEqual(pkg, snapshot);

  const card = (await rpc('vault.state')).active_card;
  assert.equal(card.deck_path, 'SQLite::Collation');
  assert.match(card.front_html, /Explain COLLATE unicase in SQLite/);
  assert.match(card.back_html, /CREATE TABLE t\(a TEXT COLLATE unicase\)/);
  assert.deepEqual(await bytes('/media/clip.wav'), audio);
});

test('modern .apkg with declared Frame_Content_Size (single=1) still imports cleanly', async () => {
  const SQL = await initSqlJs();
  const dbBytes = await buildModernDb(SQL, { front: 'FCS present', back: 'Works', dangling: false });
  const pkg = zipSync({
    meta: new Uint8Array([0x08, 0x03]),
    'collection.anki21b': zstdRawFrame(dbBytes, { single: true, includeSize: true }),
  });
  const { request, rpc } = client('anki-modern-fcs');
  const res = await request('/api/upload/apkg', pkg);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.result.notes_imported, 1);
  assert.equal(body.result.cards_imported, 1);
  assert.match((await rpc('vault.state')).active_card.front_html, /FCS present/);
});

test('modern .apkg rejects a note referencing a missing notetype even with dangling fields and templates', async () => {
  const SQL = await initSqlJs();
  const dbBytes = await buildModernDb(SQL, { noteMid: 1001, includeNotetype: false, dangling: true });
  const pkg = zipSync({
    meta: new Uint8Array([0x08, 0x03]),
    'collection.anki21b': zstdRawFrame(dbBytes, { windowDescriptor: 0x58, single: false, includeSize: false }),
  });
  const { request } = client('anki-modern-missing-mid');
  const res = await request('/api/upload/apkg', pkg);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'INVALID_APKG');
});

test('modern .apkg rejects oversized Zstd windows (including 32-bit shift overflow) with 413', async () => {
  const SQL = await initSqlJs();
  const dbBytes = await buildModernDb(SQL, { dangling: false });
  const { request } = client('anki-modern-oversize-window');

  for (const wd of [0x78, 0xf8]) {
    const pkg = zipSync({
      meta: new Uint8Array([0x08, 0x03]),
      'collection.anki21b': zstdRawFrame(dbBytes, { windowDescriptor: wd, single: false, includeSize: false }),
    });
    assert.throws(() => readPackage(pkg), err => err.code === 'TOO_LARGE' && err.status === 413);
    const res = await request('/api/upload/apkg', pkg);
    assert.equal(res.status, 413);
    assert.equal((await res.json()).error.code, 'TOO_LARGE');
  }
});

test('modern .apkg rejects unknown-length Zstd frames exceeding per-entry and cumulative budgets with 413', async () => {
  const { request } = client('anki-modern-budget');

  // collection.anki21b expanding beyond limits.json (4 MiB).
  const hugeDbPkg = zipSync({
    meta: new Uint8Array([0x08, 0x03]),
    'collection.anki21b': zstdRleFrame(0x41, limits.json + 1),
  });
  const resDb = await request('/api/upload/apkg', hugeDbPkg);
  assert.equal(resDb.status, 413);
  assert.equal((await resDb.json()).error.code, 'TOO_LARGE');

  // Cumulative media blobs exceeding limits.archive (16 MiB) even though each is <= limits.media (10 MiB).
  const SQL = await initSqlJs();
  const dbBytes = await buildModernDb(SQL, { dangling: false });
  const blobSize = 6 * 1024 * 1024;
  const manifest = encodeMediaManifest([
    ['a.bin', { length: blobSize }],
    ['b.bin', { length: blobSize }],
    ['c.bin', { length: blobSize }],
  ]);
  const hugeMediaPkg = zipSync({
    meta: new Uint8Array([0x08, 0x03]),
    'collection.anki21b': zstdRawFrame(dbBytes, { windowDescriptor: 0x58, single: false, includeSize: false }),
    media: zstdRawFrame(manifest, { windowDescriptor: 0x58, single: false, includeSize: false }),
    '0': zstdRleFrame(0x42, blobSize),
    '1': zstdRleFrame(0x43, blobSize),
    '2': zstdRleFrame(0x44, blobSize),
  });
  const resMedia = await request('/api/upload/apkg', hugeMediaPkg);
  assert.equal(resMedia.status, 413);
  assert.equal((await resMedia.json()).error.code, 'TOO_LARGE');
});

test('modern .apkg rejects trailing bytes, concatenated frames, invalid headers, truncation and corrupt blocks with 400', async () => {
  const SQL = await initSqlJs();
  const dbBytes = await buildModernDb(SQL, { dangling: false });
  const valid = zstdRawFrame(dbBytes, { windowDescriptor: 0x58, single: false, includeSize: false });
  const cases = [
    // Trailing garbage byte after a valid single frame.
    concatBytes([valid, new Uint8Array([0x00])]),
    // Concatenated second Zstd frame.
    concatBytes([valid, zstdRawFrame(utf8.encode('extra'), { windowDescriptor: 0x58, single: false, includeSize: false })]),
    // Reserved flag bit set (flag & 8).
    new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x08, 0x58, 0x01, 0x00, 0x00]),
    // Dictionary ID flag bit set (flag & 3).
    new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x01, 0x58, 0x01, 0x00, 0x00]),
    // Invalid block type (type = 3).
    new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x58, 0x07, 0x00, 0x00]),
    // Truncated frame.
    valid.subarray(0, valid.length - 2),
    // Corrupt compressed block (type = 2, last = 1, length = 8) inside valid header.
    new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x58, 0x45, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
  ];
  const { request } = client('anki-modern-corrupt');
  for (const [i, payload] of cases.entries()) {
    const pkg = zipSync({
      meta: new Uint8Array([0x08, 0x03]),
      'collection.anki21b': payload,
    });
    const res = await request('/api/upload/apkg', pkg);
    assert.equal(res.status, 400, `case ${i}`);
    assert.equal((await res.json()).error.code, 'INVALID_APKG', `case ${i}`);
  }
});

test('modern .apkg rejects mismatched declared Frame_Content_Size (both > and < actual) and forged tiny FCS on RLE bomb', async () => {
  const SQL = await initSqlJs();
  const dbBytes = await buildModernDb(SQL, { dangling: false });
  const { request, revision } = client('anki-modern-fcs-mismatch');
  const before = await revision();

  for (const single of [true, false]) {
    for (const [label, fcs] of [
      ['declared > actual', dbBytes.length + 16],
      ['declared < actual', dbBytes.length - 16],
    ]) {
      const pkg = zipSync({
        meta: new Uint8Array([0x08, 0x03]),
        'collection.anki21b': zstdRawFrame(dbBytes, { windowDescriptor: 0x58, single, fcs }),
      });
      assert.throws(() => readPackage(pkg), err => err.code === 'INVALID_APKG' && err.status === 400, `${label} single=${single}`);
      const res = await request('/api/upload/apkg', pkg);
      assert.equal(res.status, 400, `${label} single=${single}`);
      assert.equal((await res.json()).error.code, 'INVALID_APKG', `${label} single=${single}`);
      assert.equal(await revision(), before, `${label} single=${single}`);
    }

    const rleBomb = zipSync({
      meta: new Uint8Array([0x08, 0x03]),
      'collection.anki21b': zstdRleFrame(0x41, limits.json + 1, { windowDescriptor: 0x58, single, fcs: 10 }),
    });
    assert.throws(() => readPackage(rleBomb), err => err.code === 'TOO_LARGE' && err.status === 413, `forged tiny FCS RLE single=${single}`);
    const resBomb = await request('/api/upload/apkg', rleBomb);
    assert.equal(resBomb.status, 413, `forged tiny FCS RLE single=${single}`);
    assert.equal((await resBomb.json()).error.code, 'TOO_LARGE', `forged tiny FCS RLE single=${single}`);
    assert.equal(await revision(), before, `forged tiny FCS RLE single=${single}`);
  }
});

test('modern .apkg streams many tiny raw blocks (>2000) and growing RLE media without FCS through a single buffer', async () => {
  const SQL = await initSqlJs();
  const paddedFront = 'Chunked DB ' + 'f'.repeat(50000);
  const paddedBack = 'Padded answer ' + 'b'.repeat(50000);
  const dbBytes = await buildModernDb(SQL, { front: paddedFront, back: paddedBack, dangling: false });
  const blockCount = Math.ceil(dbBytes.length / 64);
  assert.ok(blockCount > 2000, `expected >2000 raw blocks, got ${blockCount}`);

  // 100 KiB RLE media blob starts as a tiny frame (<20 bytes) and forces multiple buffer doublings.
  const mediaSize = 100 * 1024;
  const manifest = encodeMediaManifest([['padded.bin', { length: mediaSize }]]);
  const pkg = zipSync({
    meta: new Uint8Array([0x08, 0x03]),
    'collection.anki21b': zstdRawFrame(dbBytes, { windowDescriptor: 0x58, single: false, includeSize: false, maxBlock: 64 }),
    media: zstdRawFrame(manifest, { windowDescriptor: 0x58, single: false, includeSize: false, maxBlock: 16 }),
    '0': zstdRleFrame(0x5a, mediaSize, { windowDescriptor: 0x58, single: false, fcs: null }),
  });

  const { request, rpc, bytes } = client('anki-modern-many-blocks');
  const res = await request('/api/upload/apkg', pkg);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.result.notes_imported, 1);
  assert.equal(body.result.media_files_imported, 1);
  assert.match((await rpc('vault.state')).active_card.front_html, /Chunked DB/);
  const downloaded = await bytes('/media/padded.bin');
  assert.equal(downloaded.length, mediaSize);
  assert.equal(downloaded[0], 0x5a);
  assert.equal(downloaded[mediaSize - 1], 0x5a);
});

test('scoped COLLATE unicase normalization preserves default literals, ignores non-target tables/views, and skips legacy .anki2', async () => {
  // Direct lexical safety check: preserves SQL comments and quoted string/default literals.
  assert.equal(
    normalizeUnicase(
      "CREATE TABLE notetypes(name TEXT COLLATE unicase DEFAULT 'COLLATE unicase', alt TEXT COLLATE \"unicase\", b TEXT COLLATE [unicase]) -- COLLATE unicase\n/* COLLATE unicase */",
    ),
    "CREATE TABLE notetypes(name TEXT COLLATE NOCASE DEFAULT 'COLLATE unicase', alt TEXT COLLATE NOCASE, b TEXT COLLATE NOCASE) -- COLLATE unicase\n/* COLLATE unicase */",
  );
  assert.equal(
    normalizeUnicase("CREATE TABLE t(a TEXT DEFAULT 'it''s COLLATE unicase', b TEXT COLLATE unicase_custom)"),
    "CREATE TABLE t(a TEXT DEFAULT 'it''s COLLATE unicase', b TEXT COLLATE unicase_custom)",
  );

  const SQL = await initSqlJs();
  const db = new SQL.Database();
  let modernBytes;
  try {
    db.run(`
      CREATE TABLE notetypes(id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE DEFAULT 'COLLATE unicase', mtime_secs INTEGER, usn INTEGER, config BLOB);
      CREATE TABLE fields(ntid INTEGER, ord INTEGER, name TEXT COLLATE NOCASE, config BLOB, PRIMARY KEY(ntid, ord)) WITHOUT ROWID;
      CREATE TABLE templates(ntid INTEGER, ord INTEGER, name TEXT COLLATE NOCASE, mtime_secs INTEGER, usn INTEGER, config BLOB, PRIMARY KEY(ntid, ord)) WITHOUT ROWID;
      CREATE TABLE decks(id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE, mtime_secs INTEGER, usn INTEGER, common BLOB, kind BLOB);
      CREATE INDEX ix_decks_name ON decks(name COLLATE NOCASE);
      CREATE TABLE extra(x TEXT COLLATE NOCASE);
      CREATE VIEW v_extra AS SELECT x FROM extra ORDER BY x COLLATE NOCASE;
      CREATE TABLE notes(id INTEGER PRIMARY KEY, guid TEXT, mid INTEGER, mod INTEGER, usn INTEGER, tags TEXT, flds TEXT, sfld TEXT, csum INTEGER, flags INTEGER, data TEXT);
      CREATE TABLE cards(id INTEGER PRIMARY KEY, nid INTEGER, did INTEGER, ord INTEGER, mod INTEGER, usn INTEGER, type INTEGER, queue INTEGER, due INTEGER, ivl INTEGER, factor INTEGER, reps INTEGER, lapses INTEGER, left INTEGER, odue INTEGER, odid INTEGER, flags INTEGER, data TEXT);
      CREATE TABLE revlog(id INTEGER PRIMARY KEY, cid INTEGER, usn INTEGER, ease INTEGER, ivl INTEGER, lastIvl INTEGER, factor INTEGER, time INTEGER, type INTEGER);
    `);
    const ntCfg = new Uint8Array([...ufield(1, 0), ...sfield(3, '.card{font-size:16px}')]);
    const tmplCfg = new Uint8Array([...sfield(1, '{{Front}}'), ...sfield(2, '{{FrontSide}}<hr>{{Back}}')]);
    // Omit name so SQLite uses DEFAULT 'COLLATE unicase'.
    db.run('INSERT INTO notetypes(id, mtime_secs, usn, config) VALUES (2001,0,0,?)', [ntCfg]);
    db.run('INSERT INTO fields VALUES (2001,0,?,?)', ['Front', new Uint8Array()]);
    db.run('INSERT INTO fields VALUES (2001,1,?,?)', ['Back', new Uint8Array()]);
    db.run('INSERT INTO templates VALUES (2001,0,?,?,?,?)', ['Card 1', 0, 0, tmplCfg]);
    db.run('INSERT INTO decks VALUES (1,?,?,?,?,?)', ['Scoped', 0, 0, new Uint8Array(), new Uint8Array()]);
    db.run('INSERT INTO notes VALUES (10,?,?,0,0,?,?,?,?,0,?)', ['guid-scoped-1', 2001, '', 'Q\x1fA', 'Q', 0, '']);
    db.run('INSERT INTO cards VALUES (20,10,1,0,0,0,0,0,1,0,0,0,0,0,0,0,0,?)', ['']);
    db.run('PRAGMA writable_schema=ON;');
    try {
      db.run("UPDATE sqlite_master SET sql = replace(sql, 'COLLATE NOCASE', 'COLLATE unicase') WHERE sql IS NOT NULL");
    } finally {
      db.run('PRAGMA writable_schema=RESET;');
    }
    modernBytes = db.export();
  } finally {
    db.close();
  }

  const modernPkg = zipSync({
    meta: new Uint8Array([0x08, 0x03]),
    'collection.anki21b': zstdRawFrame(modernBytes, { windowDescriptor: 0x58, single: false, includeSize: false }),
  });
  const modernClient = client('anki-modern-scoped-unicase');
  const modernRes = await modernClient.request('/api/upload/apkg', modernPkg);
  assert.equal(modernRes.status, 200);
  const state = await modernClient.rpc('vault.state');
  // The imported note type got its name from DEFAULT 'COLLATE unicase', proving string literals were preserved.
  assert.ok(state.note_types.some(t => t.name === 'COLLATE unicase'));

  // Build two legacy .anki2 packages: one standard, and one whose queried table uses COLLATE unicase.
  function buildLegacyDb(withUnicaseOnNotes) {
    const ldb = new SQL.Database();
    try {
      ldb.run(`
        CREATE TABLE col(id INTEGER PRIMARY KEY, models TEXT, decks TEXT);
        CREATE TABLE notes(id ${withUnicaseOnNotes ? 'TEXT COLLATE NOCASE' : 'INTEGER PRIMARY KEY'}, guid TEXT, mid INTEGER, tags TEXT, flds TEXT);
        CREATE TABLE cards(id INTEGER PRIMARY KEY, nid ${withUnicaseOnNotes ? 'TEXT' : 'INTEGER'}, did INTEGER, ord INTEGER, type INTEGER, queue INTEGER, ivl INTEGER, reps INTEGER, lapses INTEGER);
        CREATE TABLE revlog(id INTEGER PRIMARY KEY, cid INTEGER, ease INTEGER, time INTEGER, type INTEGER);
      `);
      const models = JSON.stringify({
        1001: {
          id: 1001, name: 'LegacyBasic', type: 0, css: '',
          flds: [{ ord: 0, name: 'Front' }, { ord: 1, name: 'Back' }],
          tmpls: [{ ord: 0, name: 'Card 1', qfmt: '{{Front}}', afmt: '{{Back}}' }],
        },
      });
      const decks = JSON.stringify({ 1: { id: 1, name: 'LegacyDeck' } });
      ldb.run('INSERT INTO col VALUES (1,?,?)', [models, decks]);
      ldb.run('INSERT INTO notes VALUES (?,?,?,?,?)', [withUnicaseOnNotes ? '10' : 10, 'guid-legacy-1', 1001, '', 'LegacyQ\x1fLegacyA']);
      ldb.run('INSERT INTO cards VALUES (20,?,1,0,0,0,0,0,0)', [withUnicaseOnNotes ? '10' : 10]);
      if (withUnicaseOnNotes) {
        ldb.run('PRAGMA writable_schema=ON;');
        try {
          ldb.run("UPDATE sqlite_master SET sql = replace(sql, 'COLLATE NOCASE', 'COLLATE unicase') WHERE tbl_name = 'notes'");
        } finally {
          ldb.run('PRAGMA writable_schema=RESET;');
        }
      }
      return ldb.export();
    } finally {
      ldb.close();
    }
  }

  const legacyClient = client('anki-legacy-no-rewrite');
  const okLegacy = zipSync({ 'collection.anki2': buildLegacyDb(false), media: utf8.encode('{}') });
  const okRes = await legacyClient.request('/api/upload/apkg', okLegacy);
  assert.equal(okRes.status, 200);
  assert.match((await legacyClient.rpc('vault.state')).active_card.front_html, /LegacyQ/);

  const beforeRev = await legacyClient.revision();
  const unicaseLegacy = zipSync({ 'collection.anki2': buildLegacyDb(true), media: utf8.encode('{}') });
  const badRes = await legacyClient.request('/api/upload/apkg', unicaseLegacy);
  assert.equal(badRes.status, 400);
  assert.equal((await badRes.json()).error.code, 'INVALID_APKG');
  assert.equal(await legacyClient.revision(), beforeRev);
});

test('Anki import ignores corrupt orphan revlog timestamps and rejects corrupt imported revlog timestamps without bricking epoch_day_utc', async () => {
  const SQL = await initSqlJs();
  function buildDbWithRevlog(revlogCid, revlogId) {
    const db = new SQL.Database();
    try {
      db.run(`
        CREATE TABLE col(id INTEGER PRIMARY KEY, models TEXT, decks TEXT);
        CREATE TABLE notes(id INTEGER PRIMARY KEY, guid TEXT, mid INTEGER, tags TEXT, flds TEXT);
        CREATE TABLE cards(id INTEGER PRIMARY KEY, nid INTEGER, did INTEGER, ord INTEGER, type INTEGER, queue INTEGER, ivl INTEGER, reps INTEGER, lapses INTEGER);
        CREATE TABLE revlog(id, cid INTEGER, ease INTEGER, time INTEGER, type INTEGER);
      `);
      const models = JSON.stringify({
        1001: {
          id: 1001, name: 'Basic', type: 0, css: '',
          flds: [{ ord: 0, name: 'Front' }, { ord: 1, name: 'Back' }],
          tmpls: [{ ord: 0, name: 'Card 1', qfmt: '{{Front}}', afmt: '{{Back}}' }],
        },
      });
      const decks = JSON.stringify({ 1: { id: 1, name: 'Deck' } });
      db.run('INSERT INTO col VALUES (1,?,?)', [models, decks]);
      db.run('INSERT INTO notes VALUES (10,?,?,?,?)', ['guid-rev-1', 1001, '', 'Question\x1fAnswer']);
      db.run('INSERT INTO cards VALUES (20,10,1,0,0,0,0,0,0)');
      db.run('INSERT INTO revlog VALUES (?,?,?,?,?)', [revlogId, revlogCid, 3, 1000, 1]);
      return db.export();
    } finally {
      db.close();
    }
  }

  // Orphan revlog row with non-numeric timestamp must not corrupt epoch_day_utc.
  const orphanClient = client('anki-orphan-revlog');
  const orphanPkg = zipSync({ 'collection.anki2': buildDbWithRevlog(999, 'corrupt-ts'), media: utf8.encode('{}') });
  const okRes = await orphanClient.request('/api/upload/apkg', orphanPkg);
  assert.equal(okRes.status, 200);
  const backup = await orphanClient.bytes('/api/download/backup');
  const restored = client('anki-orphan-revlog-restored');
  assert.equal((await restored.request('/api/upload/backup', backup)).status, 200);

  // Matching card revlog row with non-numeric or negative timestamp must fail cleanly with 400.
  const badClient = client('anki-corrupt-revlog');
  const before = await badClient.revision();
  for (const badId of ['corrupt-ts', -1000000000000000]) {
    const pkg = zipSync({ 'collection.anki2': buildDbWithRevlog(20, badId), media: utf8.encode('{}') });
    const res = await badClient.request('/api/upload/apkg', pkg);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'INVALID_APKG');
    assert.equal(await badClient.revision(), before);
  }
});

test('modern .apkg accepts 0-byte media entry and rejects Stored ZIP entries with mismatched originalSize', async () => {
  const SQL = await initSqlJs();
  const dbBytes = await buildModernDb(SQL, { front: 'EmptyMedia', back: 'OK', dangling: false });
  const emptyMediaPkg = zipSync({
    meta: new Uint8Array([0x08, 0x03]),
    'collection.anki21b': zstdRawFrame(dbBytes, { windowDescriptor: 0x58, single: false, includeSize: false }),
    media: new Uint8Array(0),
  });
  const okClient = client('anki-modern-zero-media');
  const okRes = await okClient.request('/api/upload/apkg', emptyMediaPkg);
  assert.equal(okRes.status, 200);
  assert.equal((await okRes.json()).result.notes_imported, 1);

  // Forge a Stored ZIP entry claiming originalSize=0 while compressed size > 0.
  const stored = new Uint8Array(zipSync({ 'collection.anki2': [dbBytes, { level: 0 }] }));
  const dv = new DataView(stored.buffer);
  dv.setUint32(22, 0, true);
  for (let i = 0; i < stored.length - 28; i++) {
    if (stored[i] === 0x50 && stored[i + 1] === 0x4b && stored[i + 2] === 0x01 && stored[i + 3] === 0x02) {
      dv.setUint32(i + 24, 0, true);
    }
  }
  assert.throws(() => readPackage(stored), err => err.code === 'INVALID_APKG' && err.status === 400);
});
