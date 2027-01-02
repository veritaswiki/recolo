import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';

test('a local write cannot acknowledge an unseen remote change or authorize a stale restore', async (t) => {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { documentElement: { dataset: { runtime: 'sites' } } });
  globalThis.window = win;
  globalThis.document = doc;
  let unsubscribe;
  t.after(() => {
    unsubscribe?.();
    delete globalThis.window;
    delete globalThis.document;
  });
  let serverRevision = 1;
  let expectedRestore;
  t.mock.method(globalThis, 'fetch', async (path, request) => {
    if (path === '/api/revision') return Response.json({ ok: true, revision: serverRevision });
    if (path === '/api/upload/backup') {
      expectedRestore = request.headers['X-Recolo-Revision'];
      return Response.json({ ok: false, error: { code: 'CONFLICT' } }, { status: 409 });
    }
    const write = path !== '/api/rpc' || JSON.parse(request.body).method !== 'vault.state';
    if (write) serverRevision++;
    const headers = { 'X-Recolo-Revision': String(serverRevision) };
    if (write) headers['X-Recolo-Changed'] = '1';
    return Response.json({ ok: true, result: {} }, { headers });
  });
  const { rpc, subscribeEvents, uploadFile } = await import('../public/js/rpc.js');
  const events = [];
  unsubscribe = subscribeEvents(event => events.push(event.type));
  const poll = async () => {
    win.dispatchEvent(new Event('focus'));
    await setImmediate();
  };
  await rpc('vault.state');
  serverRevision++; // A different device grades the current card.
  await rpc('settings.update', { theme: 'dark' });
  assert.deepEqual(events, ['reconnected']);
  await assert.rejects(uploadFile('/api/upload/backup', new Blob()), { code: 'CONFLICT' });
  assert.equal(expectedRestore, '1');
  // A superseded state response must leave the gap visible to the next poll.
  await rpc('vault.state', {}, { isCurrent: () => false });
  await poll();
  assert.deepEqual(events, ['reconnected', 'reconnected']);
  await rpc('vault.state');
  events.length = 0;
  await rpc('settings.update', { theme: 'light' });
  await poll();
  assert.deepEqual(events, []);
  await assert.rejects(uploadFile('/api/upload/backup', new Blob()), { code: 'CONFLICT' });
  assert.equal(expectedRestore, '4');
  serverRevision++;
  await uploadFile('/api/upload/media', new Blob());
  assert.deepEqual(events, ['reconnected']);
  await rpc('vault.state');
  unsubscribe();
  serverRevision++;
  await rpc('settings.update', { language: 'en' });
  await poll();
  assert.deepEqual(events, ['reconnected']);
});
