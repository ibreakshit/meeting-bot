import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateAndApplyCorrections } from './patches';
import type { CorrectionPatch, OriginalTranscript } from './types';
const original: OriginalTranscript = { sourceHash: 'hash', language: 'en', segments: [{ id: 's1', text: '😀 한국 gloomit and gloomit', words: [] }, { id: 's2', text: 'Google Meet', words: [] }] };
const patch: CorrectionPatch = { id: 'p1', segmentId: 's1', start: 5, end: 12, original: 'gloomit', replacement: 'Google Meet', evidence: [{ segmentId: 's2', quote: 'Google Meet' }] };
function apply(patches: CorrectionPatch[], sourceHash = 'hash') { return validateAndApplyCorrections(original, [{ sourceHash, patches, unresolved: [] }]); }
test('code-point offsets preserve emoji, Korean and repeated phrases with exact corrected ranges', () => {
  const before = JSON.stringify(original); const result = apply([patch]);
  assert.equal(result.segments[0].text, '😀 한국 Google Meet and gloomit');
  assert.deepEqual(result.applied[0].correctedRange, { segmentId: 's1', start: 5, end: 16 });
  assert.equal(JSON.stringify(original), before);
});
test('two replacements derive ranges in ascending output order', () => {
  const result = apply([patch, { ...patch, id: 'p2', start: 17, end: 24 }]);
  assert.equal(result.segments[0].text, '😀 한국 Google Meet and Google Meet');
  assert.equal(result.applied[1].correctedRange.start, 21);
});
for (const [label, update] of Object.entries({ missing: { segmentId: 'missing' }, offset: { start: 6 }, empty: { replacement: '' }, evidence: { evidence: [{ segmentId: 's2', quote: 'not there' }] }, removal: { replacement: ' ' } })) {
  test(`rejects ${label} without modifying source`, () => { const result = apply([{ ...patch, ...update }]); assert.equal(result.applied.length, 0); assert.equal(result.segments[0].text, original.segments[0].text); });
}
test('stale hash rejects all edits', () => { assert.equal(apply([patch], 'stale').applied.length, 0); });
test('overlap rejects every conflicting edit rather than choosing model order', () => {
  const result = apply([patch, { ...patch, id: 'p2' }]); assert.equal(result.applied.length, 0); assert.equal(result.rejected.length, 2);
});
test('numerical and negation changes are unresolved', () => {
  for (const replacement of ['Google Meet 2', 'not Google Meet', '안 Google Meet']) {
    const result = apply([{ ...patch, replacement }]); assert.equal(result.applied.length, 0); assert.equal(result.unresolved.length, 1);
  }
});
test('preserves contracted English and Korean negation and rejects sentence removal', () => {
  for (const [text, replacement] of [['I didn\'t agree.', 'I did agree.'], ['I haven’t agreed.', 'I have agreed.'], ['동의하지 않았어요.', '동의했어요.'], ['Hello. Delete this sentence.', 'Hello.']]) {
    const source: OriginalTranscript = { sourceHash: 'hash', language: 'en', segments: [{ id: 's', text, words: [] }] };
    const result = validateAndApplyCorrections(source, [{ sourceHash: 'hash', unresolved: [], patches: [{ id: 'p', segmentId: 's', start: 0, end: Array.from(text).length, original: text, replacement, evidence: [{ segmentId: 's', quote: text }] }] }]);
    assert.equal(result.applied.length, 0, text);
  }
});
test('spelled-out numerical content is preserved', () => {
  const text = 'twenty';
  const result = validateAndApplyCorrections({ sourceHash: 'hash', language: 'en', segments: [{ id: 's', text, words: [] }] }, [{ sourceHash: 'hash', unresolved: [], patches: [{ id: 'p', segmentId: 's', start: 0, end: 6, original: text, replacement: 'thirty', evidence: [{ segmentId: 's', quote: text }] }] }]);
  assert.equal(result.applied.length, 0);
});

test('unchanged model patches never become corrections', () => {
  const source = { sourceHash: 'hash', language: 'en', segments: [{ id: 's', text: 'Hello', words: [] }] };
  const result = validateAndApplyCorrections(source, [{ sourceHash: 'hash', patches: [{ id: 'p', segmentId: 's', start: 0, end: 5, original: 'Hello', replacement: 'Hello', evidence: [{ segmentId: 's', quote: 'Hello' }] }], unresolved: [] }]);
  assert.equal(result.applied.length, 0);
  assert.equal(result.segments[0].text, 'Hello');
});

test('locates a unique exact quote despite invalid offsets and returns code-point ranges', () => {
  const result = apply([{ ...patch, original: 'and', replacement: 'plus', start: -1, end: 999 }]);
  assert.equal(result.segments[0].text, '😀 한국 gloomit plus gloomit');
  assert.equal(result.applied[0].start, 13);
  assert.equal(result.applied[0].end, 16);
  assert.deepEqual(result.applied[0].correctedRange, { segmentId: 's1', start: 13, end: 17 });
});

test('checks chunk ownership against the located quote', () => {
  const candidate = { ...patch, original: 'and', replacement: 'plus', start: 5, end: 8 };
  const proposal = { sourceHash: 'hash', patches: [candidate], unresolved: [] };
  const inside = validateAndApplyCorrections(original, [{ ...proposal, owned: [{ segmentId: 's1', start: 13, end: 16 }] }]);
  const outside = validateAndApplyCorrections(original, [{ ...proposal, owned: [{ segmentId: 's1', start: 5, end: 8 }] }]);
  assert.equal(inside.applied.length, 1);
  assert.equal(outside.rejected[0].reason, 'Outside chunk ownership');
});

test('rejects a repeated quote when offsets do not identify an exact occurrence', () => {
  assert.equal(apply([{ ...patch, start: 6 }]).rejected[0].reason, 'Ambiguous source quote');
});

test('rejects a missing, empty or differently cased quote', () => {
  for (const original of ['absent', '', 'Gloomit']) {
    const result = apply([{ ...patch, original }]);
    assert.equal(result.rejected[0].reason, 'Source quote mismatch');
  }
});

test('rejects a quote that splits a Unicode code point', () => {
  const result = apply([{ ...patch, original: '\uD83D', start: 0, end: 1 }]);
  assert.equal(result.rejected[0]?.reason, 'Source quote mismatch');
  assert.equal(result.segments[0].text, original.segments[0].text);
});
