import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createGatewayServer, detectCoreBinary } from '../server.mjs';

const binPath = detectCoreBinary();
const options = {
  timeout: 90_000,
  skip: !process.env.RECOLO_BIN && !existsSync(binPath) && 'Build the native RPC core or specify RECOLO_BIN',
};

async function sandbox(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'recolo-native-test-'));
  const gateways = new Set();
  t.after(async () => {
    for (const gateway of gateways) await gateway.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return async (name, demo = false) => {
    const vaultDir = path.join(root, name);
    const gateway = createGatewayServer({ vaultDir, binPath, demo, port: 0, logger: {} });
    gateways.add(gateway);
    let url;
    try {
      ({ url } = await gateway.listen());
    } catch (err) {
      assert.equal(gateway.server.listening, false);
      await gateway.close();
      throw err;
    }
    const request = (route, init) => fetch(url + route, { signal: AbortSignal.timeout(30_000), ...init });
    const call = async (method, params = {}) => {
      const res = await request('/api/rpc', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method, params }),
      });
      const payload = await res.json();
      if (!res.ok || !payload.ok) throw Object.assign(new Error(payload.error.message), { code: payload.error.code });
      return payload.result;
    };
    const download = async (format) => {
      const res = await request('/api/download/' + format);
      if (!res.ok) throw new Error(await res.text());
      return Buffer.from(await res.arrayBuffer());
    };
    const upload = async (format, body) => {
      const res = await request('/api/upload/' + format, { method: 'POST', body });
      const payload = await res.json();
      if (!res.ok || !payload.ok) throw Object.assign(new Error(payload.error.message), { code: payload.error.code });
      return payload.result;
    };
    return { gateway, vaultDir, call, request, download, upload };
  };
}

test('native vault excludes a second process, then reopens after a clean shutdown', options, async (t) => {
  const launch = await sandbox(t);
  const first = await launch('shared');
  const state = await first.call('vault.state');
  assert.equal(state.totals.decks, 0);
  await assert.rejects(launch('shared'), { code: /CORE_EXITED|CORE_WRITE_FAILED/ });
  await first.call('deck.create', { name: '我的卡组' });
  await first.call('settings.update', { rollover_hour: 0, follow_system_zone: false, tz_offset_s: 20700 });
  await first.gateway.close();
  const second = await launch('shared', true);
  const next = await second.call('vault.state');
  assert.deepEqual(next.decks.map((deck) => deck.full_path), ['我的卡组']);
  assert.equal(next.meta.rollover_hour, 0);
  assert.equal(next.meta.follow_system_zone, false);
  assert.equal(next.meta.tz_offset_s, 20700);
});

test('native browser backup verifies media before replacement and survives restart', options, async (t) => {
  const launch = await sandbox(t);
  const source = await launch('source', true);
  const before = await source.call('vault.state');
  assert.equal(before.totals.cards, 19);
  const wav = await fs.readFile(path.join(source.vaultDir, 'media', 'chime.wav'));
  const attachment = Buffer.from('完整保留原来的附件内容');
  const longPath = path.join('media', '本地资料'.repeat(12) + '.txt');
  await fs.writeFile(path.join(source.vaultDir, longPath), attachment);
  const backup = await source.download('backup');
  const tar = gunzipSync(backup);
  const offset = tar.indexOf(attachment);
  assert.ok(offset >= 0);
  tar[offset] ^= 1;
  await source.call('deck.create', { name: 'After backup' });
  await fs.writeFile(path.join(source.vaultDir, longPath), 'modified');
  await assert.rejects(source.upload('backup', gzipSync(tar)));
  const unchanged = await source.call('vault.state');
  assert.equal(unchanged.totals.decks, before.totals.decks + 1);
  assert.equal(await fs.readFile(path.join(source.vaultDir, longPath), 'utf8'), 'modified');
  const restored = await source.upload('backup', backup);
  assert.equal(restored.cards, before.totals.cards);
  assert.equal(restored.includes_media, true);
  await assert.rejects(launch('source'), { code: /CORE_EXITED|CORE_WRITE_FAILED/ });
  await source.gateway.close();
  const reopened = await launch('source');
  const after = await reopened.call('vault.state');
  for (const key of ['cards', 'decks', 'notes', 'events']) assert.equal(after.totals[key], before.totals[key], key);
  assert.deepEqual(await fs.readFile(path.join(reopened.vaultDir, longPath)), attachment);
  assert.deepEqual(Buffer.from(await (await reopened.request('/media/chime.wav')).arrayBuffer()), wav);
  assert.equal((await fs.readdir(source.vaultDir)).some((name) => name.startsWith('.recolo-restore-')), false);
});

test('native APKG download imports into a fresh vault with the original card count and audio', options, async (t) => {
  const launch = await sandbox(t);
  const from = await launch('source', true);
  const to = await launch('target');
  const apkg = await from.download('apkg');
  const result = await to.upload('apkg', apkg);
  assert.equal(result.cards_imported, 19);
  assert.equal((await to.call('vault.state')).totals.cards, 19);
  const sound = await to.request('/media/chime.wav');
  assert.equal(sound.status, 200);
  assert.deepEqual(Buffer.from(await sound.arrayBuffer()), await fs.readFile(path.join(from.vaultDir, 'media', 'chime.wav')));
  await assert.rejects(to.upload('gguf', 'invalid weights'), { code: 'MODEL_ERROR' });
  assert.equal((await fs.readdir(to.vaultDir)).some((name) => name.startsWith('.recolo-model-')), false);
});

test('two clients cannot overwrite a changed note, double-grade, or undo someone else’s review', options, async (t) => {
  const launch = await sandbox(t);
  const { call } = await launch('concurrent');
  const { deck_uid } = await call('deck.create', { name: 'New deck' });
  const created = await call('editor.save_note', { deck_uid, field_values: ['原稿', '背面'] });
  const note = await call('editor.load_note', { note_uid: created.note_uid });
  const old = await call('vault.state', { include_review: true });
  const stale = { deck_uid, note_uid: note.note_uid, expected_revision: note.revision };
  await call('editor.save_note', { ...stale, field_values: ['修改', '背面'] });
  await assert.rejects(call('editor.save_note', { ...stale, field_values: ['过期', '背面'] }), { code: 'STALE_NOTE' });
  const grade = (card) => call('review.commit', { card_uid: card.card_uid, expected_revision: card.revision, rating: 3 });
  await assert.rejects(grade(old.active_card), { code: 'STALE_REVIEW' });
  const current = await call('vault.state', { include_review: true });
  const results = await Promise.allSettled([grade(current.active_card), grade(current.active_card)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'STALE_REVIEW');
  await assert.rejects(call('review.undo', { expected_event_uid: 'outdated' }), { code: 'STALE_REVIEW' });
  const graded = await call('vault.state');
  assert.equal(graded.totals.events, 1);
  const undone = await call('review.undo', { expected_event_uid: graded.undo_event_uid });
  assert.equal(undone.totals.events, 0);
});

test('deleting a deck tree preserves moved cards, review history and note ownership after restore', options, async (t) => {
  const launch = await sandbox(t);
  const { call, upload, download } = await launch('split-cards');
  const a = await call('deck.create', { name: 'Original' });
  const b = await call('deck.create', { name: 'Child', parent_path: 'Original' });
  const c = await call('deck.create', { name: 'Keep' });
  const fields = ['{{c1::one}} {{c2::two}}', ''];
  const { note_uid } = await call('editor.save_note', { deck_uid: a.deck_uid, field_values: fields });
  const { active_card: first } = await call('vault.state', { include_review: true });
  await call('review.commit', { card_uid: first.card_uid, expected_revision: first.revision, rating: 3 });
  await call('browser.bulk', { action: 'move_deck', card_uids: [first.card_uid], target_deck_uid: c.deck_uid });
  const note = await call('editor.load_note', { note_uid });
  await call('editor.save_note', {
    note_uid, expected_revision: note.revision, note_type_uid: note.note_type_uid, deck_uid: b.deck_uid, field_values: fields,
  });
  assert.equal((await call('browser.query', { deck_prefix: 'Original::Child' })).total, 1);
  await call('deck.delete', { deck_uid: a.deck_uid });
  await assert.rejects(call('editor.save_note', { deck_uid: b.deck_uid, field_values: fields }), { code: 'NOT_FOUND' });
  for (let i = 0; i < 2; i++) {
    if (i === 1) await upload('backup', await download('backup'));
    const kept = await call('browser.card_detail', { card_uid: first.card_uid });
    assert.equal(kept.ordinal, first.ordinal);
    assert.equal(kept.history.length, 1);
    assert.equal(kept.deck_path, 'Keep');
    const owner = await call('editor.load_note', { note_uid });
    assert.equal(owner.deck_uid, c.deck_uid);
    assert.equal((await call('browser.query')).total, 1);
  }
});

test('startup rolls back an interrupted on-disk restore without opening a partial database', options, async (t) => {
  const launch = await sandbox(t);
  const source = await launch('interrupted');
  const { vaultDir } = source;
  await source.call('deck.create', { name: 'Original' });
  await source.gateway.close();
  const pending = path.join(vaultDir, '.recolo-restore-pending');
  const previous = path.join(pending, 'previous');
  await fs.mkdir(previous, { recursive: true });
  await fs.mkdir(path.join(pending, 'failed'));
  await fs.writeFile(path.join(pending, 'version'), 'recolo.rpc.restore.v1');
  await fs.writeFile(path.join(vaultDir, 'media', '原始文件'), 'preserve');
  for (const entry of await fs.readdir(vaultDir)) {
    if (entry === 'media' || entry.startsWith('recolo.sqlite3')) {
      await fs.rename(path.join(vaultDir, entry), path.join(previous, entry));
    }
  }
  await fs.mkdir(path.join(pending, 'installing'));
  await fs.writeFile(path.join(vaultDir, 'recolo.sqlite3'), 'partial');
  const reopened = await launch('interrupted');
  assert.equal((await reopened.call('vault.state')).decks[0].full_path, 'Original');
  assert.equal(await fs.readFile(path.join(vaultDir, 'media', '原始文件'), 'utf8'), 'preserve');
  assert.equal(existsSync(pending), false);
});
