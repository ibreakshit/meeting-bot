import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TranscriptQueue } from './queue';
import type { TranscriptStorage } from './storage';
import { renderRelabel } from './whisperx';

export class RelabelError extends Error {}

interface RelabelDependencies {
  queue: Pick<TranscriptQueue, 'claimRelabel' | 'finishRelabel' | 'get' | 'renew'>;
  storage: Pick<TranscriptStorage, 'readParticipantTimeline' | 'readArtifact' | 'uploadArtifacts'>;
  signal: AbortSignal;
}

export async function relabelTranscript(jobId: string, expectedRevision: string, { queue, storage, signal }: RelabelDependencies, rollbackTo?: string) {
  signal.throwIfAborted();
  const token = await queue.claimRelabel(jobId, expectedRevision);
  if (!token) throw new RelabelError('Relabel unavailable for this revision or while the transcript queue is busy');
  const ownership = new AbortController();
  const operation = AbortSignal.any([signal, ownership.signal]);
  const renewal = setInterval(() => {
    void queue.renew(jobId, token).then(owned => { if (!owned) ownership.abort(); }, () => ownership.abort());
  }, 30_000);
  let directory: string | undefined;
  let released = false;
  try {
    const current = await queue.get(jobId);
    const original = current?.original;
    if (!original || original.revisionId !== expectedRevision) throw new RelabelError('Original revision changed');
    if (rollbackTo) {
      const revision = current.revisions.find(item => item.revisionId === rollbackTo);
      if (!revision?.keys.display?.startsWith(`meeting-bot/transcripts/${jobId}/original/${rollbackTo}/`)) throw new RelabelError('Original rollback revision unavailable');
      await storage.readArtifact(revision, 'display', undefined, operation);
      operation.throwIfAborted();
      released = await queue.finishRelabel(jobId, token, expectedRevision, rollbackTo);
      if (!released) throw new RelabelError('Relabel ownership or recording source changed');
      return { status: 'rolled-back', previousRevision: expectedRevision, revisionId: rollbackTo };
    }
    const timeline = await storage.readParticipantTimeline(current.source, operation);
    if (!timeline) throw new RelabelError('Missing stored Meet participant timeline');
    const [native, display, diarization, context] = await Promise.all(
      (['json', 'display', 'diarization', 'meetingContext'] as const).map(async artifact =>
        JSON.parse((await storage.readArtifact(original, artifact, undefined, operation)).toString('utf8')))
    );
    directory = await mkdtemp(join(tmpdir(), 'meeting-relabel-'));
    const input = join(directory, 'input.json');
    await writeFile(input, JSON.stringify({ native, display, diarization, context, timeline }), { mode: 0o600, signal: operation });
    const result = await renderRelabel(input, join(directory, 'revision'), operation);
    const { status, before, after } = result;
    if (status !== 'changed') return { status, before, after, revisionId: expectedRevision };

    const { artifacts } = result;
    artifacts.warnings = original.warnings || [];
    if (original.keys.runtime) {
      artifacts.runtime = join(directory, 'transcription-runtime.json');
      await writeFile(artifacts.runtime, await storage.readArtifact(original, 'runtime', undefined, operation), { mode: 0o600, signal: operation });
    }
    const revision = await storage.uploadArtifacts(jobId, randomUUID(), artifacts, 'original', original.sourceHash, undefined, operation);
    operation.throwIfAborted();
    released = await queue.finishRelabel(jobId, token, expectedRevision, revision);
    if (!released) throw new RelabelError('Relabel ownership or recording source changed');
    return { status: 'published', before, after, previousRevision: expectedRevision, revisionId: revision.revisionId };
  } finally {
    clearInterval(renewal);
    try {
      if (!released) await queue.finishRelabel(jobId, token, expectedRevision);
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }
}
