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
