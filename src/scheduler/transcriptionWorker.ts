import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import type { TranscriptQueue } from '../transcription/queue';
import type { TranscriptStorage } from '../transcription/storage';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.string().regex(/^[a-zA-Z0-9-]{1,80}$/);
const warnings = z.array(z.string().max(2048)).max(200);
const artifactNames = ['json', 'display', 'txt', 'srt', 'vtt', 'diarization', 'runtime', 'audit', 'meetingContext'] as const;
const artifactName = z.enum(artifactNames);
const artifact = z.strictObject({
  revisionId: revision, sourceHash: hash, warnings: warnings.optional(),
  keys: z.strictObject({
    json: z.string(), display: z.string(), txt: z.string(), srt: z.string(), vtt: z.string(), diarization: z.string(),
    runtime: z.string().optional(), audit: z.string().optional(), meetingContext: z.string().optional(),
  }),
  hashes: z.partialRecord(artifactName, hash),
});
const update = z.strictObject({
  original: artifact.optional(), latestCorrection: artifact.optional(), warnings: warnings.optional(),
  originalState: z.enum(['queued', 'running', 'ready']).optional(),
  correctionState: z.enum(['pending', 'running', 'ready', 'skipped']).optional(),
  fingerprint: z.strictObject({ sha256: hash, etag: z.string().max(256).optional(), versionId: z.string().max(1024).optional() }).optional(),
  nextAttemptAt: z.number().int().nonnegative().optional(),
});
const lease = z.strictObject({ token: z.uuid() });
const request = z.discriminatedUnion('action', [
  lease.extend({ action: z.literal('renew') }), lease.extend({ action: z.literal('read') }),
  lease.extend({ action: z.literal('progress'), update }), lease.extend({ action: z.literal('finish'), update }),
  lease.extend({ action: z.literal('fail'), stage: z.enum(['original', 'correction']), error: z.enum([
    'Recording source changed; transcript unavailable.', 'Transcription timed out.', 'Transcription failed.',
    'Correction timed out; original remains available.', 'Correction failed; original remains available.',
  ]) }),
  lease.extend({ action: z.literal('artifact'), name: artifactName, revision }),
]);

function validArtifact(jobId: string, stage: string, manifest?: z.infer<typeof artifact>): boolean {
  return !manifest || Object.entries(manifest.keys).every(([name, key]) => {
    const extension = ['txt', 'srt', 'vtt'].includes(name) ? name : 'json';
    return key === `meeting-bot/transcripts/${jobId}/${stage}/${manifest.revisionId}/${name}.${extension}`
      && Boolean(manifest.hashes[name as keyof typeof manifest.hashes]);
  });
}

export function createTranscriptionWorkerApp(
  queue: TranscriptQueue, keyDigest: () => Promise<string>, storage?: Pick<TranscriptStorage, 'readArtifact'>,
) {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const route = (handler: (req: express.Request, res: express.Response) => Promise<void>): express.RequestHandler =>
    (req, res, next) => { void handler(req, res).catch(next); };
  app.use((req, res, next) => {
    void (async () => {
      const key = /^Bearer ([!-~]{1,256})$/.exec(req.get('authorization') || '')?.[1];
      const expected = hash.safeParse((await keyDigest()).trim());
      if (!key || !expected.success || !timingSafeEqual(createHash('sha256').update(key).digest(), Buffer.from(expected.data, 'hex'))) {
        res.sendStatus(401); return;
      }
      // Keep the association between key and lease internal to the scheduler.
      res.locals.leasePrefix = `api:${expected.data}:`;
      next();
    })().catch(next);
  });
  app.use(express.json({ limit: '64kb' }));
  app.post('/claim', route(async (_req, res) => {
    const prefix: string = res.locals.leasePrefix;
    const claim = await queue.claim('m5', prefix);
    if (claim) res.json({ ...claim, token: claim.token.slice(prefix.length) });
    else res.sendStatus(204);
  }));
  app.post('/:jobId/:action', route(async (req, res) => {
    const id = hash.safeParse(req.params.jobId);
    const parsed = request.safeParse({ ...req.body, action: req.params.action });
    if (!id.success || !parsed.success) { res.sendStatus(400); return; }
    const jobId = id.data;
    const action = parsed.data;
    const token = res.locals.leasePrefix + action.token;
    if (action.action === 'read' || action.action === 'artifact') {
      const job = await queue.getOwned(jobId, token);
      if (!job) { res.sendStatus(409); return; }
      if (action.action === 'read') { res.json(job); return; }
      if (!storage || !job.original || job.original.revisionId !== action.revision || !job.original.keys[action.name]) {
        res.sendStatus(404); return;
      }
      res.type('application/octet-stream').send(await storage.readArtifact(job.original, action.name));
      return;
    }
    if ('update' in action && (!validArtifact(jobId, 'original', action.update.original)
      || !validArtifact(jobId, 'corrections', action.update.latestCorrection))) { res.sendStatus(400); return; }
    const accepted = action.action === 'renew' ? await queue.renew(jobId, token)
      : action.action === 'progress' ? await queue.publish(jobId, token, action.update)
        : action.action === 'finish' ? await queue.finish(jobId, token, action.update)
          : await queue.fail(jobId, token, action.stage, action.error);
    res.sendStatus(accepted ? 204 : 409);
  }));
  const onError: express.ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) { next(error); return; }
    res.sendStatus(error.status === 400 || error.status === 413 ? error.status : 503);
  };
  app.use(onError);
  return app;
}
