import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArtifactManifest, TranscriptManifest } from './types';
import { relabelTranscript } from './relabel';

test('missing stored timeline releases the lease before refusing the relabel', async () => {
  const id = 'a'.repeat(64);
  const original = { revisionId: 'first' } as ArtifactManifest;
  const manifest = { original, source: { botId: 'bot' } } as TranscriptManifest;
  const releases: unknown[][] = [];
  await assert.rejects(relabelTranscript(id, 'first', {
    queue: {
      claimRelabel: async () => 'token',
      get: async () => manifest,
      renew: async () => true,
      finishRelabel: async (...args) => { releases.push(args); return true; }
    },
    storage: {
      readParticipantTimeline: async () => undefined,
      readArtifact: async () => assert.fail('No artifacts should be read without a timeline'),
      uploadArtifacts: async () => assert.fail('No artifacts should be uploaded without a timeline')
    },
    signal: new AbortController().signal
  }), /stored Meet participant timeline/);
  assert.deepEqual(releases, [[id, 'token', 'first']]);
});

test('format-only publication uses stored original and corrected artifacts and retains both previous pointers', async () => {
  const id = 'b'.repeat(64);
  const original = { revisionId: 'first', sourceHash: 'source' } as ArtifactManifest;
  const corrected = { revisionId: 'corrected-first', sourceHash: 'source' } as ArtifactManifest;
  const manifest = { original, latestCorrection: corrected, source: { botId: 'bot' } } as TranscriptManifest;
  const expected = [{ segmentId: 'second', offset: 0 }];
  const releases: unknown[][] = [];
  const uploaded: string[] = [];
  const result = await relabelTranscript(id, 'first', {
    queue: {
      claimRelabel: async (...args: unknown[]) => { assert.deepEqual(args, [id, 'first', true]); return 'token'; },
      get: async () => manifest,
      renew: async () => true,
      finishRelabel: async (...args: unknown[]) => { releases.push(args); return true; },
    },
    storage: {
      readParticipantTimeline: async () => assert.fail('Formatting must work without a timeline'),
      readArtifact: async () => assert.fail('No rollback requested'),
      restoreArtifacts: async (revision: ArtifactManifest, directory: string) => {
        const { mkdir, writeFile } = await import('node:fs/promises');
        const { join } = await import('node:path');
        await mkdir(directory, { recursive: true });
        const display = join(directory, 'display.json');
        await writeFile(display, JSON.stringify({ language: 'en', segments: [{ id: 'first', speaker: 's', text: 'First sentence.', words: [] }, { id: 'second', speaker: 's', text: 'Second sentence.', words: [] }] }));
        const paths = { display, json: display, diarization: display, txt: join(directory, 'out.txt'), srt: join(directory, 'out.srt'), vtt: join(directory, 'out.vtt'), language: 'en', warnings: [] };
        await Promise.all([paths.txt, paths.srt, paths.vtt].map(path => writeFile(path, 'First sentence.\nSecond sentence.\n')));
        assert.ok([original, corrected].includes(revision));
        return paths;
      },
      uploadArtifacts: async (_id: string, revisionId: string, artifacts: { display: string }, version?: string) => {
        const { readFile } = await import('node:fs/promises');
        assert.deepEqual(JSON.parse(await readFile(artifacts.display, 'utf8')).paragraphBreaks, expected);
        uploaded.push(version || '');
        return { revisionId, sourceHash: 'source' } as ArtifactManifest;
      },
    },
    format: async () => ({ breaks: expected, fallback: false }),
    signal: new AbortController().signal,
  }, undefined, true);
  assert.equal(result.status, 'published');
  assert.deepEqual(uploaded, ['original', 'corrected']);
  assert.equal(releases.length, 1);
  assert.equal((releases[0][3] as { corrected: ArtifactManifest }).corrected.sourceHash, 'source');
});
