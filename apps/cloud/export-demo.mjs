// Capture only the built-in synthetic deck. Never accept a vault path as input.
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const here = fileURLToPath(new URL('.', import.meta.url));
const binary = resolve(process.env.RECOLO_BIN || join(here, '../../build/recolo-linux'));
const dir = await mkdtemp(join(tmpdir(), 'recolo-sites-demo-'));
try {
  const backup = join(dir, 'backup');
  const calls = [['demo.seed'], ['vault.state'], ['backup.export', { path: backup }]];
  const run = spawnSync(binary, ['--rpc', '--vault', join(dir, 'synthetic')], {
    input: calls.map(([method, params = {}], id) => JSON.stringify({ id, method, params })).join('\n') + '\n',
    encoding: 'utf8', env: { ...process.env, TZ: 'UTC' },
  });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(run.stderr);
  const replies = run.stdout.trim().split('\n').map(line => JSON.parse(line));
  if (replies.length !== calls.length || replies.some(r => !r.ok)) throw new Error('Native demo export failed');
  const read = name => readFile(join(backup, 'records', name), 'utf8');
  const snapshot = JSON.parse(await read('snapshot.json'));
  const events = (await read('review_events.jsonl')).trim().split('\n').map(line => JSON.parse(line));
  const { study_day, totals } = replies[1].result;
  if (snapshot.schema_version !== 2 || snapshot.cards.length !== 19 || events.length !== totals.events) {
    throw new Error('Unexpected demo format. Check the native snapshot contract before deploying.');
  }
  const chime = (await readFile(join(backup, 'media/chime.wav'))).toString('base64');
  await writeFile(join(here, 'demo.generated.json'), JSON.stringify({ snapshot, events, chime, day: study_day.day_offset }));
  console.log('Exported synthetic Recolo demo', totals);
} finally {
  await rm(dir, { recursive: true, force: true });
}
