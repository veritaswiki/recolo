import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createGatewayServer, detectCoreBinary, parseArgs } from '../server.mjs';
import { RpcBridge, RpcError } from '../rpc-bridge.mjs';

async function fixture(t, perform = async () => ({})) {
  const vaultDir = await fs.mkdtemp(path.join(os.tmpdir(), 'recolo-gateway-test-'));
  const calls = [];
  const bridge = {
    status: 'running',
    start() {},
    async close() {},
    health() { return { status: this.status }; },
    async call(method) {
      assert.equal(method, 'vault.state');
      return { decks: [] };
    },
    async callTimed(method, params) {
      calls.push({ method, params });
      return { result: await perform(method, params), coreMs: 1.25 };
    },
  };
  const gateway = createGatewayServer({ vaultDir, bridge, port: 0 });
  t.after(async () => {
    await gateway.close();
    await fs.rm(vaultDir, { recursive: true, force: true });
  });
  const { url } = await gateway.listen();
  const request = (route, init) => fetch(url + route, { signal: AbortSignal.timeout(8000), ...init });
  const rpc = (method, headers = {}, params = {}) => request('/api/rpc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ method, params }),
  });
  return { url, request, rpc, calls, vaultDir, bridge };
}

test('CLI keeps demo data isolated, honors explicit paths and rejects malformed values', async (t) => {
  assert.equal(parseArgs([], {}).vault, path.join(os.homedir(), '.recolo', 'vault'));
  assert.equal(parseArgs(['--demo'], {}).vault, path.join(os.homedir(), '.recolo', 'demo'));
  const opts = parseArgs(['--demo', '--vault=some dir', '--host', '[::1]', '--port=0', '--bin', 'custom', '--build-if-missing'], {});
  assert.equal(opts.vault, path.resolve('some dir'));
  assert.equal(opts.host, '::1');
  assert.equal(opts.port, 0);
  assert.equal(opts.bin, path.resolve('custom'));
  assert.equal(opts.buildIfMissing, false);
  assert.equal(parseArgs([], { RECOLO_DEMO: '1', RECOLO_VAULT: 'chosen' }).vault, path.resolve('chosen'));
  for (const args of [['--port=12x'], ['--port', '-1'], ['--vault='], ['--bin', '--demo'], ['--unknown']]) {
    assert.throws(() => parseArgs(args, {}));
  }
  assert.throws(() => parseArgs([], { RECOLO_PORT: '65536' }));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'recolo-detect-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'build'));
  const exe = path.join(root, 'build', 'recolo-linux');
  await fs.writeFile(exe, '', { mode: 0o700 });
  assert.equal(detectCoreBinary(root, {}), exe);
});

test('only same-origin browser requests and vault operations reach the core', async (t) => {
  const { url, request, rpc, calls } = await fixture(t);
  for (const headers of [{ Origin: 'http://127.0.0.1:1' }, { Origin: 'null' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal((await rpc('vault.state', headers)).status, 403);
  }
  const hostStatus = await new Promise((resolve, reject) => {
    http.get(url + '/api/health', { headers: { Host: 'other.invalid' } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(hostStatus, 403);
  assert.equal((await rpc('vault.state', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await request('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400);
  for (const method of ['anki.export', 'anki.import', 'backup.export', 'backup.restore', 'scheduler.import_gguf', 'unknown']) {
    assert.equal((await rpc(method)).status, 403, method);
  }
  assert.deepEqual(calls, []);
  const health = await request('/api/health');
  assert.equal(health.status, 200);
  const allowed = await rpc('vault.state', { Origin: url, 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('x-recolo-core-ms'), '1.25');
  assert.deepEqual(calls, [{ method: 'vault.state', params: {} }]);
});

test('health reflects a restarting core, including HEAD requests', async (t) => {
  const { bridge, request } = await fixture(t);
  bridge.status = 'restarting';
  for (const method of ['GET', 'HEAD']) {
    const res = await request('/api/health', { method });
    assert.equal(res.status, 503);
    if (method === 'GET') assert.equal((await res.json()).ok, false);
    else assert.equal(await res.text(), '');
  }
});

test('static assets and private media use separate content policies and byte ranges', async (t) => {
  const { vaultDir, request } = await fixture(t);
  const media = path.join(vaultDir, 'media');
  await fs.mkdir(media);
  await fs.writeFile(path.join(media, 'note.wav'), '0123456789');
  await fs.writeFile(path.join(media, 'attachment.html'), '<html>attachment</html>');
  const page = await request('/editor');
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.match(await page.text(), /appearance.js/);
  const bytes = await request('/media/note.wav', { headers: { Range: 'bytes=3-5' } });
  assert.equal(bytes.status, 206);
  assert.equal(bytes.headers.get('content-range'), 'bytes 3-5/10');
  assert.equal(bytes.headers.get('cache-control'), 'private, no-store');
  assert.equal(await bytes.text(), '345');
  const attachment = await request('/media/attachment.html');
  assert.equal(attachment.headers.get('content-type'), 'application/octet-stream');
  assert.match(attachment.headers.get('content-security-policy'), /sandbox/);
  await fs.rename(media, path.join(vaultDir, 'elsewhere'));
  await fs.symlink('elsewhere', media);
  assert.equal((await request('/media/note.wav')).status, 403);
});

test('SSE reports successful writes with the originating tab identifier only', async (t) => {
  const { request, rpc } = await fixture(t);
  const events = await request('/api/events');
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    assert.equal((await rpc('vault.state')).status, 200);
    assert.equal((await rpc('media.check')).status, 200);
    assert.equal((await rpc('preset.evaluate_fsrs', {}, { optimize: true, apply: false })).status, 200);
    assert.equal((await rpc('deck.create', { 'X-Recolo-Client': 'tab_1' })).status, 200);
    let received = '';
    while (!received.includes('data: ')) received += (await reader.read()).value;
    const event = JSON.parse(received.split('data: ')[1].split('\n')[0]);
    assert.equal(event.method, 'deck.create');
    assert.equal(event.source, 'tab_1');
    assert.equal(typeof event.ts, 'number');
    assert.equal((await rpc('media.check', { 'X-Recolo-Client': 'tab_2' }, { delete_unused: true })).status, 200);
    let cleanup = '';
    while (!cleanup.includes('data: ')) cleanup += (await reader.read()).value;
    const change = JSON.parse(cleanup.split('data: ')[1].split('\n')[0]);
    assert.equal(change.method, 'media.check');
    assert.equal(change.source, 'tab_2');
  } finally {
    await reader.cancel();
  }
});

test('model upload retains the validated file outside media and cleans up a rejected file', async (t) => {
  const { request, vaultDir, calls } = await fixture(t, async (method, params) => {
    assert.equal(method, 'scheduler.import_gguf');
    if (await fs.readFile(params.path, 'utf8') !== 'accepted') throw new RpcError('MODEL_ERROR', 'Invalid weights');
    return { fingerprint: { loaded: true } };
  });
  const upload = (body) => request('/api/upload/gguf', { method: 'POST', headers: { 'X-Filename': 'private.gguf' }, body });
  const ok = await upload('accepted');
  assert.equal(ok.status, 200);
  const file = calls[0].params.path;
  assert.equal(path.dirname(path.dirname(file)), vaultDir);
  assert.notEqual(path.basename(path.dirname(file)), 'media');
  assert.equal(await fs.readFile(file, 'utf8'), 'accepted');
  assert.equal((await fs.stat(file)).mode & 0o077, 0);
  assert.equal((await upload('invalid')).status, 400);
  await assert.rejects(fs.stat(calls[1].params.path), { code: 'ENOENT' });
});

test('full backup handles long UTF-8 media names and rejects partial archives before calling restore', async (t) => {
  const name = '附件'.repeat(30) + '.wav';
  const data = Buffer.alloc(140_347, 0x6a);
  let restores = 0;
  const { request } = await fixture(t, async (method, params) => {
    const index = path.join(params.path, 'backup.json');
    const media = path.join(params.path, 'media');
    if (method === 'backup.export') {
      await fs.mkdir(media, { recursive: true });
      await fs.writeFile(index, '{"version":1}');
      await fs.writeFile(path.join(media, name), data);
    } else {
      assert.equal(method, 'backup.restore');
      assert.deepEqual(await fs.readFile(path.join(media, name)), data);
      assert.equal(await fs.readFile(index, 'utf8'), '{"version":1}');
      restores++;
    }
    return { files: 2 };
  });
  const download = await request('/api/download/backup');
  assert.equal(download.status, 200);
  const archive = Buffer.from(await download.arrayBuffer());
  const tar = gunzipSync(archive);
  const upload = (body) => request('/api/upload/backup', { method: 'POST', headers: { 'X-Filename': 'backup.tar' }, body });
  for (const good of [tar, archive]) assert.equal((await upload(good)).status, 200);
  const duplicate = Buffer.concat([tar.subarray(0, 1024), tar]);
  for (const bad of [Buffer.from('unsupported'), archive.subarray(0, -5), tar.subarray(0, -512), Buffer.alloc(1024), duplicate]) {
    const res = await upload(bad);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'INVALID_BACKUP_ARCHIVE');
  }
  assert.equal(restores, 2);
});

test('non-ASCII attachments serve safely and media uploads prevent case-only and dot-dot collisions', async (t) => {
  const { vaultDir, request } = await fixture(t);
  const media = path.join(vaultDir, 'media');
  await fs.mkdir(media, { recursive: true });
  await fs.writeFile(path.join(media, '笔记.txt'), 'utf8-attachment');
  const dl = await request('/media/' + encodeURIComponent('笔记.txt'));
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-type'), 'application/octet-stream');
  assert.match(dl.headers.get('content-disposition'), /attachment; filename="[^"]*"; filename\*=UTF-8''%E7%AC%94%E8%AE%B0\.txt/);
  assert.equal(await dl.text(), 'utf8-attachment');

  const upload = async (name, body) => {
    const res = await request('/api/upload/media', { method: 'POST', headers: { 'X-Filename': name }, body });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };
  const first = await upload('Photo.png', 'img-a');
  const sameCaseFold = await upload('photo.png', 'img-a');
  assert.equal(sameCaseFold.deduplicated, true);
  assert.equal(sameCaseFold.filename, first.filename);
  const diffCaseFold = await upload('photo.png', 'img-b');
  assert.equal(diffCaseFold.deduplicated, false);
  assert.notEqual(diffCaseFold.filename.toLowerCase(), first.filename.toLowerCase());
  const dotdot = await upload('foo..bar.wav', 'audio-1');
  const trailingDots = await upload('clip..wav', 'audio-2');
  assert.ok(!dotdot.filename.includes('..'), dotdot.filename);
  assert.ok(!trailingDots.filename.includes('..'), trailingDots.filename);
});

test('RpcBridge enforces maxLineBytes even when an oversized response ends with a newline', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'recolo-bridge-limit-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const script = path.join(tmp, 'fake-core.mjs');
  await fs.writeFile(script, [
    `#!${process.execPath}`,
    'import readline from "node:readline";',
    'const rl = readline.createInterface({ input: process.stdin });',
    'rl.on("line", (line) => {',
    '  const req = JSON.parse(line);',
    '  const result = req.method === "big" ? { pad: "x".repeat(2000) } : { ok: true };',
    '  process.stdout.write(JSON.stringify({ id: req.id, ok: true, result }) + "\\n");',
    '});',
  ].join('\n'), { mode: 0o755 });
  const bridge = new RpcBridge({
    binPath: script,
    vaultDir: tmp,
    maxLineBytes: 512,
    baseBackoffMs: 20,
    logger: { error() {} },
  });
  t.after(() => bridge.close());
  await assert.rejects(() => bridge.call('big'), (err) => err.code === 'RESPONSE_TOO_LARGE');
  const small = await bridge.call('small');
  assert.deepEqual(small, { ok: true });
});
