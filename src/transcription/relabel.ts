import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadTranscriptionConfig } from './config';
import { formatParagraphArtifacts, planParagraphs } from './paragraphs';
import type { FormattingRevision, TranscriptQueue } from './queue';
import type { TranscriptStorage } from './storage';
import type { ArtifactManifest } from './types';
import { renderRelabel } from './whisperx';

export class RelabelError extends Error {}

interface RelabelDependencies {
  queue: Pick<TranscriptQueue, 'claimRelabel' | 'finishRelabel' | 'get' | 'renew'>;
  storage: Pick<TranscriptStorage, 'readParticipantTimeline' | 'readArtifact' | 'uploadArtifacts'>;
  format?: typeof planParagraphs;
  signal: AbortSignal;
}

export async function relabelTranscript(
  jobId: string, expectedRevision: string,
  { queue, storage, signal, format }: RelabelDependencies & { storage: RelabelDependencies['storage'] & Partial<Pick<TranscriptStorage, 'restoreArtifacts'>> },
  rollbackTo?: string, formatOnly = false, rollbackCorrectedTo?: string,
) {
  signal.throwIfAborted();
  const token = await (formatOnly ? queue.claimRelabel(jobId, expectedRevision, true) : queue.claimRelabel(jobId, expectedRevision));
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
    if (formatOnly) {
      const corrected = current.latestCorrection;
      const update: FormattingRevision = { expectedCorrected: corrected?.revisionId };
      if (rollbackTo || rollbackCorrectedTo) {
        for (const [version, target] of [['original', rollbackTo], ['corrected', rollbackCorrectedTo]] as const) {
          if (!target) continue;
          const kind = version === 'original' ? 'original' : 'corrections';
          const revision = current.revisions.find(item => item.revisionId === target && item.keys.display?.startsWith(`meeting-bot/transcripts/${jobId}/${kind}/${target}/`));
          if (!revision) throw new RelabelError('Formatting rollback revision unavailable');
          await storage.readArtifact(revision, 'display', undefined, operation);
          update[version] = target;
        }
        operation.throwIfAborted();
        released = await queue.finishRelabel(jobId, token, expectedRevision, update);
        if (!released) throw new RelabelError('Formatting ownership or recording source changed');
        return { status: 'rolled-back', revisionId: rollbackTo || expectedRevision, correctedRevision: rollbackCorrectedTo || corrected?.revisionId };
      }
      directory = await mkdtemp(join(tmpdir(), 'meeting-format-'));
      let paragraphs = 0;
      let fallback = false;
      const config = loadTranscriptionConfig();
      const restoreArtifacts = storage.restoreArtifacts?.bind(storage);
      if (!restoreArtifacts) throw new Error('Formatting requires stored artifacts');
      for (const [version, previous] of [['original', original], ['corrected', corrected]] as const) {
        if (!previous) continue;
        const artifacts = await restoreArtifacts(previous, join(directory, version), operation);
        const result = await formatParagraphArtifacts(artifacts, config.gemmaUrl, operation, format);
        fallback ||= result.fallback;
        if (!result.count) continue;
        paragraphs += result.count;
        update[version] = await storage.uploadArtifacts(jobId, randomUUID(), artifacts, version, previous.sourceHash, artifacts.audit, operation);
      }
      if (!paragraphs) return { status: 'skipped', paragraphs, fallback, revisionId: expectedRevision, correctedRevision: corrected?.revisionId };
      operation.throwIfAborted();
      released = await queue.finishRelabel(jobId, token, expectedRevision, update);
      if (!released) throw new RelabelError('Formatting ownership or recording source changed');
      return {
        status: 'published', paragraphs, fallback,
        previousRevision: expectedRevision, previousCorrectedRevision: corrected?.revisionId,
        revisionId: (update.original as ArtifactManifest | undefined)?.revisionId || expectedRevision, correctedRevision: (update.corrected as ArtifactManifest | undefined)?.revisionId || corrected?.revisionId,
      };
    }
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
    await formatParagraphArtifacts(artifacts, loadTranscriptionConfig().gemmaUrl, operation, format, true);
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
