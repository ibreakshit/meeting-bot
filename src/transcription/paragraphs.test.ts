import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatParagraphDownloads, planParagraphs, validateParagraphBreaks } from './paragraphs';

const first = Array.from({ length: 45 }, () => 'word').join(' ') + '. ';
const segments = [
  { id: 'a', speaker: 's', start: 0, end: 9, text: first + 'Next sentence.', words: [] },
  { id: 'b', speaker: 's', start: 10, end: 16, text: Array.from({ length: 21 }, () => '한국어').join(' '), words: [] },
];
const baseline = [{ segmentId: 'a', offset: Array.from(first).length }];

test('breaks can only name sorted whitespace boundaries inside a speaker turn', () => {
  assert.deepEqual(validateParagraphBreaks(segments, baseline), baseline);
  for (const value of [[{ segmentId: 'a', offset: 2 }], [...baseline, ...baseline], [{ segmentId: 'gone', offset: 0 }], [{ segmentId: 'a', offset: 0 }]]) {
    assert.throws(() => validateParagraphBreaks(segments, value), /break/i);
  }
});

test('failed, invalid, empty and timed-out model output use the baseline without mutating text', async () => {
  const before = JSON.stringify(segments);
  for (const fetcher of [
    async () => { throw new Error('offline'); },
    async () => Response.json({ choices: [{ message: { content: '{"breaks":[999]}' } }] }),
    async () => Response.json({ choices: [{ message: { content: '{"breaks":[]}' } }] }),
    async () => { throw new DOMException('timeout', 'TimeoutError'); },
  ]) {
    assert.deepEqual((await planParagraphs(segments, 'http://fixture/v1', new AbortController().signal, fetcher)).breaks, baseline);
  }
  assert.equal(JSON.stringify(segments), before);
});

test('plain text receives paragraph spacing and subtitle cues receive only safe inline breaks', () => {
  const result = formatParagraphDownloads(segments, baseline, {
    txt: first.trimEnd() + ' Next sentence.\n',
    srt: '1\n00:00:00,000 --> 00:00:09,000\n' + first + 'Next sentence.\n\n',
    vtt: 'WEBVTT\n\n00:00:00.000 --> 00:00:09.000\n' + first + 'Next sentence.\n\n',
  });
  assert.match(result.txt, /word\.\n\nNext sentence\./);
  assert.match(result.srt, /word\.\nNext sentence\.\n\n$/);
  assert.match(result.vtt, /word\.\nNext sentence\.\n\n$/);
});
