import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { createClient } from 'redis';
import { WorkerApi } from './workerApi';
import { TranscriptQueue, transcriptJobId } from './queue';
import { RedisLedger } from '../scheduler/queue';
import type { DispatchRecord, RecordingPayload } from '../scheduler/types';

const container = `transcription-test-${randomUUID()}`;
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim();
const config = { queueName: 'fixture:jobs', resultList: 'fixture:results', failureList: 'fixture:failures', workers: [],
  transcriptionEnabled: true, s3: { bucket: 'fixture' } };
const source = { botId: 'bot', recordingId: 'recording', bucket: 'fixture', key: 'audio.webm' };
let client: ReturnType<typeof createClient>;
let ledger: RedisLedger;
let queue: TranscriptQueue;
let created = false;
const payload: RecordingPayload = { recordingId: source.recordingId, status: 'completed', timestamp: '2020-01-01T00:00:00Z',
  metadata: { botId: source.botId, storage: { provider: 's3', bucket: source.bucket, key: source.key } } };
async function dispatch() {
  const botPayload = { botId: source.botId, provider: 'google' as const, url: 'https://meet.google.com/abc-defg-hij', name: 'Fixture', timezone: 'UTC', teamId: 'fixture', userId: 'fixture', bearerToken: 'fixture' };
  await ledger.enqueue({ botId: source.botId, payload: botPayload, serializedPayload: JSON.stringify(botPayload), memberInstanceKeys: ['fixture'], pushedAt: Date.now(), scheduledStart: Date.now(), scheduledEnd: Date.now() + 60000, state: 'queued' } as DispatchRecord);
}
before(async () => {
  docker('run', '-d', '--name', container, '-p', '127.0.0.1::6379', 'redis:7-alpine', 'redis-server', '--appendonly', 'yes', '--appendfsync', 'always', '--aof-load-truncated', 'no');
  created = true;
  const port = JSON.parse(docker('inspect', '--format', '{{json .NetworkSettings.Ports}}', container))['6379/tcp'][0].HostPort;
  client = createClient({ url: `redis://127.0.0.1:${port}`, socket: { reconnectStrategy: false } });
  await client.connect();
});
after(async () => { if (client?.isOpen) await client.close(); if (created) docker('rm', '-f', container); });
beforeEach(async () => {
  await client.flushDb(); ledger = new RedisLedger(client, config); await ledger.initialize();
  queue = new TranscriptQueue(client, config.queueName, 'fixture'); await dispatch();
});
for (const order of ['webhook-first', 'redis-first']) test(`${order} completion queues once and preserves meeting outcome`, async () => {
  if (order === 'webhook-first') await ledger.addRecording(payload);
  await client.rPush(config.resultList, JSON.stringify(payload)); await ledger.ingestResults();
  await ledger.addRecording(payload); await ledger.reconcileTranscriptions();
  const claim = await queue.claim('worker'); assert.equal(claim?.jobId, transcriptJobId(source));
  assert.equal(await queue.claim('other'), null);
  assert.equal((await ledger.listDispatches())[0].outcome?.status, 'completed');
});
test('reconciliation recovers a crash after result merge before enqueue', async () => {
  const disabled = new RedisLedger(client, { ...config, transcriptionEnabled: false });
  await client.rPush(config.resultList, JSON.stringify(payload)); await disabled.ingestResults();
  await ledger.reconcileTranscriptions(); assert.equal((await queue.claim('worker'))?.jobId, transcriptJobId(source));
});
test('conflicting locations block enqueue and publication by a previously valid owner', async () => {
  await ledger.addRecording(payload); const claim = await queue.claim('worker'); assert.ok(claim);
  await ledger.addRecording({ ...payload, metadata: { ...payload.metadata, storage: { provider: 's3', bucket: 'fixture', key: 'other.webm' } } });
  assert.equal(await queue.publish(claim.jobId, claim.token, { originalState: 'ready' }), false);
  await assert.rejects(queue.ensureJob(source), /conflict|eligible/i);
});
test('expired leases are reclaimed and stale owners cannot publish or fail', async () => {
  await ledger.addRecording(payload); const first = await queue.claim('one'); assert.ok(first);
  await client.zAdd(`${config.queueName}:transcripts:leases`, { score: 0, value: first.jobId });
  const second = await queue.claim('two'); assert.ok(second); assert.notEqual(first.token, second.token);
  assert.equal(await queue.publish(first.jobId, first.token, { originalState: 'ready' }), false);
  assert.equal(await queue.renew(first.jobId, first.token), false);
  assert.equal(await queue.publish(second.jobId, second.token, { originalState: 'running' }), true);
});
test('activation survives restart and excludes previously accepted recordings', async () => {
  await client.del(`${config.queueName}:transcripts:activation`);
  const disabled = new RedisLedger(client, { ...config, transcriptionEnabled: false });
  await disabled.addRecording(payload);
  await new Promise(resolve => setTimeout(resolve, 5));
  await ledger.checkPersistence(); const activation = await client.get(`${config.queueName}:transcripts:activation`);
  await ledger.reconcileTranscriptions(); assert.equal(await queue.claim('worker'), null);
  await ledger.checkPersistence(); assert.equal(await client.get(`${config.queueName}:transcripts:activation`), activation);
});
test('identity includes the full canonical tuple and is independent of property insertion order', () => {
  assert.equal(transcriptJobId(source), transcriptJobId({ key: source.key, bucket: source.bucket, recordingId: source.recordingId, botId: source.botId }));
  assert.notEqual(transcriptJobId(source), transcriptJobId({ ...source, key: 'other' }));
});
test('unknown dispatch, incomplete completion and wrong bucket never queue', async () => {
  await ledger.addRecording({ ...payload, status: 'processing' });
  assert.equal(await queue.claim('worker'), null);
  await assert.rejects(queue.ensureJob(source), /eligible/);
  await ledger.addRecording({ ...payload, metadata: { ...payload.metadata, botId: 'unknown' } });
  assert.equal(await queue.claim('worker'), null);
  await ledger.addRecording({ ...payload, metadata: { ...payload.metadata, storage: { provider: 's3', bucket: 'foreign', key: source.key } } });
  assert.equal(await queue.claim('worker'), null);
});
test('queue failure cannot roll back completed recording ingestion', async () => {
  await client.set(`${config.queueName}:transcripts:jobs`, 'wrong-type');
  await client.rPush(config.resultList, JSON.stringify(payload));
  await ledger.ingestResults();
  assert.equal((await ledger.listDispatches())[0].outcome?.status, 'completed');
  assert.equal(await client.lLen(config.resultList), 0);
});
test('host-wide serialization permits only one inference job across worker processes', async () => {
  await ledger.addRecording(payload);
  await client.hSet(`${config.queueName}:scheduler:dispatches`, 'bot2', JSON.stringify({ botId: 'bot2', recording: { ...(await ledger.listDispatches())[0].recording, botId: 'bot2' } }));
  await queue.ensureJob({ ...source, botId: 'bot2' });
  assert.ok(await queue.claim('one'));
  assert.equal(await queue.claim('two'), null);
});
test('repeated worker death cannot reset the persisted three-attempt limit', async () => {
  await ledger.addRecording(payload);
  for (let index = 0; index < 3; index++) {
    const claim = await queue.claim('dying-worker'); assert.ok(claim);
    await client.zAdd(`${config.queueName}:transcripts:leases`, { value: claim.jobId, score: 0 });
  }
  assert.equal(await queue.claim('fourth'), null);
  assert.equal((await queue.get(transcriptJobId(source)))?.originalState, 'failed');
});
test('published artifact warning arrays survive Redis JSON serialization', async () => {
  await ledger.addRecording(payload); const claim = await queue.claim('worker'); assert.ok(claim);
  await queue.publish(claim.jobId, claim.token, { original: { revisionId: 'r', sourceHash: 'hash', warnings: [], keys: {}, hashes: {} } as never });
  assert.deepEqual((await queue.get(claim.jobId))?.original?.warnings, []);
});

test('relabel and rollback replace only the selected original under a revision-bound lease', async () => {
  await ledger.addRecording(payload);
  const otherSource = { ...source, botId: 'bot2' };
  await client.hSet(`${config.queueName}:scheduler:dispatches`, otherSource.botId, JSON.stringify({ botId: otherSource.botId, recording: { ...(await ledger.listDispatches())[0].recording, botId: otherSource.botId } }));
  const otherId = await queue.ensureJob(otherSource);
  const original = { revisionId: 'first', sourceHash: 'same-text', keys: {}, hashes: {} } as import('./types').ArtifactManifest;
  for (const revisionId of ['first', 'other']) {
    const claim = await queue.claim('fixture'); assert.ok(claim);
    assert.ok(await queue.finish(claim.jobId, claim.token, { original: { ...original, revisionId }, originalState: 'ready', correctionState: 'skipped' }));
  }
  const jobId = transcriptJobId(source);
  const other = await queue.get(otherId);
  assert.equal(await queue.claimRelabel(jobId, 'stale'), null);
  const token = await queue.claimRelabel(jobId, 'first'); assert.ok(token);
  assert.equal(await queue.claimRelabel(jobId, 'first'), null);
  const replacement = { ...original, revisionId: 'relabeled' };
  assert.equal(await queue.finishRelabel(jobId, token, 'first', { ...replacement, sourceHash: 'different' }), false);
  assert.ok(await queue.finishRelabel(jobId, token, 'first', replacement));
  assert.equal((await queue.get(jobId))?.original?.revisionId, 'relabeled');
  assert.deepEqual((await queue.get(jobId))?.revisions.map(revision => revision.revisionId), ['first']);
  const rollback = await queue.claimRelabel(jobId, 'relabeled'); assert.ok(rollback);
  assert.ok(await queue.finishRelabel(jobId, rollback, 'relabeled', 'first'));
  assert.equal((await queue.get(jobId))?.original?.revisionId, 'first');
  assert.deepEqual(await queue.get(otherId), other);
});

test('expired relabel leases do not enqueue inference and recording changes revoke publication', async () => {
  await ledger.addRecording(payload);
  const claim = await queue.claim('fixture'); assert.ok(claim);
  const original = { revisionId: 'first', sourceHash: 'hash', keys: {}, hashes: {} } as import('./types').ArtifactManifest;
  await queue.finish(claim.jobId, claim.token, { original, originalState: 'ready', correctionState: 'skipped' });
  const expired = await queue.claimRelabel(claim.jobId, 'first'); assert.ok(expired);
  await client.zAdd(`${config.queueName}:transcripts:leases`, { value: claim.jobId, score: 0 });
  assert.equal(await queue.claim('inference'), null);
  assert.equal(await queue.finishRelabel(claim.jobId, expired, 'first', { ...original, revisionId: 'new' }), false);
  const token = await queue.claimRelabel(claim.jobId, 'first'); assert.ok(token);
  await ledger.addRecording({ ...payload, metadata: { ...payload.metadata, storage: { provider: 's3', bucket: 'fixture', key: 'other.webm' } } });
  assert.equal(await queue.finishRelabel(claim.jobId, token, 'first', { ...original, revisionId: 'new' }), false);
  assert.ok(await queue.finishRelabel(claim.jobId, token, 'first'));
  assert.equal((await queue.get(claim.jobId))?.original?.revisionId, 'first');
});

test('formatting swaps original and corrected together and can restore both prior revisions', async () => {
  await ledger.addRecording(payload);
  const claim = await queue.claim('worker');
  assert.ok(claim);
  const { jobId } = claim;
  const artifact = (revisionId: string, kind: 'original' | 'corrections') => ({
    revisionId, sourceHash: 'same-source', keys: { display: `meeting-bot/transcripts/${jobId}/${kind}/${revisionId}/display.json` }, hashes: {},
  }) as import('./types').ArtifactManifest;
  const original = artifact('orig', 'original');
  const corrected = artifact('corr', 'corrections');
  assert.equal(await queue.publish(jobId, claim.token, { original, originalState: 'ready' }), true);
  assert.equal(await queue.finish(jobId, claim.token, { latestCorrection: corrected, correctionState: 'ready' }), true);
  const token = await queue.claimRelabel(jobId, 'orig', true);
  assert.ok(token);
  assert.equal(await queue.isIdle(), false);
  assert.equal(await queue.claim('another worker'), null);
  const updated = artifact('orig-formatted', 'original');
  const updatedCorrected = artifact('corr-formatted', 'corrections');
  assert.equal(await queue.finishRelabel(jobId, token, 'orig', { expectedCorrected: 'stale', original: updated, corrected: updatedCorrected }), false);
  assert.equal((await queue.get(jobId))?.original?.revisionId, 'orig');
  assert.equal(await queue.finishRelabel(jobId, token, 'orig', { expectedCorrected: 'corr', original: updated, corrected: updatedCorrected }), true);
  const ready = await queue.get(jobId);
  assert.equal(ready?.original?.revisionId, 'orig-formatted');
  assert.equal(ready?.latestCorrection?.revisionId, 'corr-formatted');
  assert.deepEqual(ready?.revisions.map(revision => revision.revisionId).sort(), ['corr', 'orig']);
  const rollback = await queue.claimRelabel(jobId, 'orig-formatted', true);
  assert.ok(rollback);
  assert.equal(await queue.finishRelabel(jobId, rollback, 'orig-formatted', { expectedCorrected: 'corr-formatted', original: 'orig', corrected: 'corr' }), true);
  assert.equal((await queue.get(jobId))?.original?.revisionId, 'orig');
  assert.equal((await queue.get(jobId))?.latestCorrection?.revisionId, 'corr');
  assert.equal(await queue.isIdle(), true);
});

test('worker HTTP API authenticates a dedicated key and fences concurrent and expired claims', async () => {
  const { createHash } = await import('node:crypto');
  const { createTranscriptionWorkerApp } = await import('../scheduler/transcriptionWorker');
  const digest = (key: string) => createHash('sha256').update(key).digest('hex');
  let allowed = digest('m5-fixture-key');
  const server = createTranscriptionWorkerApp(queue, async () => allowed).listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const post = (path: string, body = {}, key = 'm5-fixture-key') =>
      fetch(`http://127.0.0.1:${address.port}/${path}`, {
        method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
    await ledger.addRecording(payload);
    assert.equal((await post('claim', {}, 'mcp-fixture-key')).status, 401);
    assert.equal((await post('claim', {}, '')).status, 401);
    const attempts = await Promise.all([post('claim'), post('claim')]);
    assert.deepEqual(attempts.map(response => response.status).sort(), [200, 204]);
    const first = await attempts.find(response => response.ok && response.status === 200)!.json() as { jobId: string; token: string; attempt: number };
    assert.equal(first.attempt, 1);
    const finish = (token: string, key?: string) =>
      post(`${first.jobId}/finish`, { token, update: { correctionState: 'skipped' } }, key);
    assert.equal((await finish(randomUUID())).status, 409);
    await client.zAdd(`${config.queueName}:transcripts:leases`, { score: 0, value: first.jobId });
    assert.equal((await finish(first.token)).status, 409);
    const second = await (await post('claim')).json() as typeof first;
    assert.equal(second.jobId, first.jobId);
    assert.equal(second.attempt, 2);
    assert.equal((await finish(first.token)).status, 409);
    allowed = digest('rotated-fixture-key');
    assert.equal((await finish(second.token)).status, 401);
    assert.equal((await finish(second.token, 'rotated-fixture-key')).status, 409);
    await client.zAdd(`${config.queueName}:transcripts:leases`, { score: 0, value: first.jobId });
    const worker = new WorkerApi(new URL(`http://127.0.0.1:${address.port}/`), 'rotated-fixture-key', new AbortController().signal);
    const claim = await worker.claim();
    assert.ok(claim);
    assert.equal(await worker.renew(claim.jobId, claim.token), true);
    assert.equal(await worker.publish(claim.jobId, claim.token, { originalState: 'running' }), true);
    assert.equal((await worker.get(claim.jobId, claim.token))?.originalState, 'running');
    assert.equal(await worker.fail(claim.jobId, claim.token, 'original', 'Transcription failed.'), true);
    assert.equal((await queue.get(claim.jobId))?.originalState, 'failed');
    assert.equal(await worker.finish(claim.jobId, claim.token), false);
    assert.equal(await worker.claim(), null);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('operator retries only an unleased failed original without saved artifacts', async () => {
  await ledger.addRecording(payload);
  const jobId = transcriptJobId(source);
  const retry = () => execFileSync(process.execPath, [
    '-r', 'ts-node/register', 'src/transcription/index.ts', 'retry', '--job-id', jobId, '--stage', 'original',
  ], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TRANSCRIPTION_REDIS_URL: client.options?.url, REDIS_QUEUE_NAME: config.queueName, S3_BUCKET_NAME: source.bucket },
  }).trim();

  assert.throws(retry, /Original retry unavailable/);
  const first = await queue.claim('first'); assert.ok(first);
  assert.equal(await queue.publish(jobId, first.token, { originalState: 'failed' }), true);
  assert.throws(retry, /Original retry unavailable/);
  assert.equal(await queue.fail(jobId, first.token, 'original', 'Transcription failed.'), true);
  const dispatches = await ledger.listDispatches();
  const failed = await queue.get(jobId);
  assert.equal(retry(), 'Original retry queued');
  assert.throws(retry, /Original retry unavailable/);
  const queued = await queue.get(jobId);
  assert.equal(queued?.originalState, 'queued');
  assert.equal(queued?.correctionState, 'pending');
  assert.equal(queued?.error, undefined);
  assert.equal(queued?.attempt, 0);
  assert.deepEqual(queued?.source, failed?.source);
  assert.equal(queued?.requestedAt, failed?.requestedAt);
  assert.deepEqual(await ledger.listDispatches(), dispatches);
  const next = await queue.claim('next'); assert.ok(next);
  assert.equal(next.jobId, jobId);
  const original = { revisionId: 'r', sourceHash: 'hash', warnings: [], keys: {}, hashes: {} } as never;
  assert.equal(await queue.finish(jobId, next.token, { original, originalState: 'failed' }), true);
  assert.throws(retry, /Original retry unavailable/);
  assert.deepEqual((await queue.get(jobId))?.original, original);
  assert.equal(await queue.claim('other'), null);
});
