import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMeetingHint } from './meetingHint';

const calendar = { title: 'PolarPulse roadmap', description: '라부챗, call with Antler.', attendees: [{ email: 'private@example.test', displayName: 'Jiho Kang' }] };
const makeFetcher = (terms: string[]) => async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ terms }) } }] }));

test('selects exact source phrases with boundaries and drops inventions and addresses', async () => {
  const result = await buildMeetingHint(calendar, ['Benjamin Hori'], 'http://gemma', new AbortController().signal,
    makeFetcher(['Jiho Kang', 'Ant', 'Antler', 'PolarPulse', '라부챗', 'Benjamin Hori', 'example', 'private@example.test', 'Imaginary Inc']));
  assert.deepEqual(result, { text: 'Jiho Kang, Antler, PolarPulse, 라부챗, Benjamin Hori', method: 'gemma' });
});

test('uses names and a short title when Gemma fails and stays within the byte budget', async () => {
  const fail = async () => { throw new Error('timeout'); };
  const result = await buildMeetingHint(calendar, ['Benjamin Hori'], 'http://gemma', new AbortController().signal, fail);
  assert.deepEqual(result, { text: 'Benjamin Hori, Jiho Kang, PolarPulse roadmap', method: 'fallback' });
  const long = await buildMeetingHint(undefined, Array.from({ length: 200 }, (_, i) => '강지호 이름 ' + i), 'http://gemma', new AbortController().signal, fail);
  assert.ok(long.text && Buffer.byteLength(long.text) <= 220);
});

test('keeps source terms intact when Gemma copies title punctuation', async () => {
  const result = await buildMeetingHint({ title: 'Fanz <> Jiho Quarterly', attendees: [] }, [], 'http://gemma',
    new AbortController().signal, makeFetcher(['Fanz <> Jiho Quarterly', 'Jiho@private.example.test']));
  assert.deepEqual(result, { text: 'Fanz Jiho Quarterly', method: 'gemma' });
});

test('calendar context with an empty attendee list survives Redis Lua serialization', async () => {
  const calendar = JSON.parse('{"title":"PolarPulse review","attendees":{}}');
  const result = await buildMeetingHint(calendar, [], 'http://gemma', new AbortController().signal, makeFetcher(['PolarPulse']));
  assert.deepEqual(result, { text: 'PolarPulse', method: 'gemma' });
});
