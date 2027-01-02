import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from 'redis';
import { S3Client } from '@aws-sdk/client-s3';
import { TranscriptQueue } from './queue';
import { TranscriptStorage } from './storage';
import { processTranscriptJob } from './worker';
import { WorkerApi } from './workerApi';
import { relabelTranscript, RelabelError } from './relabel';

export async function main(args = process.argv.slice(2)): Promise<void> {
  const required = (name: string) => { const value = process.env[name]; if (!value) throw new Error(`Missing ${name}`); return value; };
  const bucket = required('S3_BUCKET_NAME');
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  const storage = () => new TranscriptStorage(new S3Client({ region: required('S3_REGION'), endpoint: process.env.S3_ENDPOINT, forcePathStyle: process.env.S3_USE_MINIO_COMPATIBILITY === 'true', credentials: { accessKeyId: required('S3_ACCESS_KEY_ID'), secretAccessKey: required('S3_SECRET_ACCESS_KEY') } }), bucket);
  const apiUrl = process.env.TRANSCRIPTION_WORKER_API_URL;
  if (!args.length && apiUrl) {
    try {
      const base = new URL(apiUrl.endsWith('/') ? apiUrl : apiUrl + '/');
      if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('Invalid worker API URL');
      const queue = new WorkerApi(base, required('TRANSCRIPTION_WORKER_KEY'), abort.signal);
      const workerStorage = storage();
      while (!abort.signal.aborted) {
        const claim = await queue.claim();
        if (claim) await processTranscriptJob(claim, {
          queue, storage: workerStorage, signal: abort.signal,
          restoreOriginal: (manifest, directory, signal) => workerStorage.restoreArtifacts(manifest, directory, signal,
            (artifact, name, _limit, readSignal) => queue.readOriginal(claim, artifact.revisionId, name, readSignal)),
        });
        else await delay(1000, undefined, { signal: abort.signal }).catch(() => undefined);
      }
      return;
    } catch (error) {
      if (!abort.signal.aborted) throw error;
      return;
    } finally {
      process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
    }
  }
  const client = createClient({ url: required('TRANSCRIPTION_REDIS_URL'), disableOfflineQueue: true, socket: { reconnectStrategy: false, connectTimeout: 5000 } }).withCommandOptions({ timeout: 5000 });
  client.on('error', () => console.error('Transcription Redis unavailable'));
  const queue = new TranscriptQueue(client, process.env.REDIS_QUEUE_NAME || 'jobs:meetbot:list', bucket);
  try {
    await client.connect();
    if (args.length) {
      if (args[0] === 'status' && args[1] === '--job-id' && /^[a-f0-9]{64}$/.test(args[2] || '') && args.length === 3) {
        const manifest = await queue.get(args[2]);
        console.log(JSON.stringify(manifest ? { jobId: manifest.jobId, originalRevision: manifest.original?.revisionId, originalState: manifest.originalState, correctionState: manifest.correctionState, attempt: manifest.attempt, warnings: manifest.warnings, error: manifest.error } : null)); return;
      }
      if (/^retry --job-id [a-f0-9]{64} --stage original$/.test(args.join(' '))) {
        if (!await queue.retryOriginal(args[2])) throw new RelabelError('Original retry unavailable: job is not an eligible failed original without a lease or saved original');
        console.log('Original retry queued'); return;
      }
      if (args.join(' ').match(/^retry --job-id [a-f0-9]{64} --stage correction$/)) {
        if (!await queue.retryCorrection(args[2])) throw new Error('Correction retry unavailable: missing original, source conflict or active worker');
        console.log('Correction retry queued'); return;
      }
      if (args.length === 1 && args[0] === 'format-all') {
        if (!await queue.isIdle()) throw new RelabelError('Transcription queue is busy');
        const dependencies = { queue, storage: storage(), signal: abort.signal };
        for (const job of await queue.listPublished()) {
          abort.signal.throwIfAborted();
          if (!job.original) continue;
          const identity = { jobId: job.jobId, botId: job.source.botId, title: job.source.calendarContext?.title };
          try {
            if (!await queue.isIdle()) {
              console.log(JSON.stringify({ ...identity, status: 'skipped', reason: 'queue busy' }));
              continue;
            }
            const result = await relabelTranscript(job.jobId, job.original.revisionId, dependencies, undefined, true);
            console.log(JSON.stringify({ ...identity, ...result }));
          } catch (error) {
            abort.signal.throwIfAborted();
            console.log(JSON.stringify({ ...identity, status: 'failed', reason: error instanceof RelabelError ? error.message : 'Artifact read, formatting or upload failed' }));
            process.exitCode = 1;
          }
        }
        return;
      }
      if (/^relabel --job-id [a-f0-9]{64} --revision [a-zA-Z0-9-]+ --format-only(?: --rollback-to [a-zA-Z0-9-]+)?(?: --rollback-corrected-to [a-zA-Z0-9-]+)?$/.test(args.join(' '))) {
        const rollback = args.indexOf('--rollback-to', 6);
        const corrected = args.indexOf('--rollback-corrected-to', 6);
        console.log(JSON.stringify(await relabelTranscript(args[2], args[4], { queue, storage: storage(), signal: abort.signal },
          rollback < 0 ? undefined : args[rollback + 1], true, corrected < 0 ? undefined : args[corrected + 1])));
        return;
      }
      if (args.join(' ').match(/^relabel --job-id [a-f0-9]{64} --revision [a-zA-Z0-9-]+(?: --rollback-to [a-zA-Z0-9-]+)?$/)
        && (args.length === 5 || args.length === 7)) {
        console.log(JSON.stringify(await relabelTranscript(args[2], args[4], { queue, storage: storage(), signal: abort.signal }, args[6])));
        return;
      }
      throw new RelabelError('Usage: transcription [status --job-id ID | retry --job-id ID --stage original|correction | format-all | relabel --job-id ID --revision REV [--format-only] [--rollback-to REV] [--rollback-corrected-to REV]]');
    }
    const workerStorage = storage();
    const ownerId = randomUUID();
    while (!abort.signal.aborted) {
      const claim = await queue.claim(ownerId);
      if (claim) await processTranscriptJob(claim, { queue, storage: workerStorage, signal: abort.signal });
      else await delay(1000, undefined, { signal: abort.signal }).catch(() => undefined);
    }
  } finally {
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
    if (client.isOpen) await client.quit();
  }
}
if (require.main === module) void main().catch(error => {
  console.error(error instanceof RelabelError ? error.message : 'Transcription worker failed; check private host diagnostics.');
  process.exitCode = 1;
});
