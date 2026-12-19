import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { openTeamsParticipantReader } from './teamsParticipants';
import { openZoomParticipantReader } from './zoomParticipants';

test('Teams reads the visible speaking ring and excludes the bot', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(await readFile(join(__dirname, 'fixtures/teams-speaker.html'), 'utf8'));
    const reader = openTeamsParticipantReader(page);
    const sample = await reader.read('Jiho\'s Assistant');
    assert.deepEqual(sample.participants.map(({ name, speaking }) => ({ name, speaking })), [
      { name: 'Morgan Stage', speaking: true }, { name: 'Alex Kim', speaking: false }
    ]);
  } finally {
    await browser.close();
  }
});

test('Zoom reads active tiles from the webclient iframe', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<iframe name="webclient"></iframe>');
    const client = page.frame({ name: 'webclient' })!;
    await client.setContent(await readFile(join(__dirname, 'fixtures/zoom-speaker.html'), 'utf8'));
    const reader = openZoomParticipantReader(client);
    const sample = await reader.read('Jiho\'s Assistant');
    assert.deepEqual(sample.participants.map(({ name, speaking }) => ({ name, speaking })), [
      { name: '박현수', speaking: true }, { name: 'Alex Kim', speaking: false }
    ]);
  } finally {
    await browser.close();
  }
});

test('Zoom reads the unmuted speaker in the default speaker view', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(await readFile(join(__dirname, 'fixtures/zoom-speaker-view.html'), 'utf8'));
    let audioActive = true;
    const reader = openZoomParticipantReader(page, async () => audioActive);
    const sample = await reader.read('Recorder');
    assert.deepEqual(sample.participants.map(({ name, speaking }) => ({ name, speaking })), [
      { name: 'Robin Field', speaking: true }
    ]);
    audioActive = false;
    assert.equal((await reader.read('Recorder')).participants[0]?.speaking, false);
    audioActive = true;
    await page.evaluate(() => {
      const template = document.querySelector<HTMLTemplateElement>('#muted-tile')!;
      document.querySelector('.single-main-container__video-frame')?.replaceWith(template.content.cloneNode(true));
    });
    assert.equal((await reader.read('Recorder')).participants[0]?.speaking, false);
  } finally {
    await browser.close();
  }
});
