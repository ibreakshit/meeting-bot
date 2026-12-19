import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { openMeetParticipantReader } from './googleMeetParticipants';

test('reads live-derived tile and People markup in isolation and distinguishes speech from silence', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(await readFile(join(__dirname, 'fixtures/meet-participants.html'), 'utf8'));
    await page.evaluate(() => { document.querySelectorAll = () => { throw new Error('Main world'); }; });
    const reader = await openMeetParticipantReader(page);
    try {
      assert.deepEqual((await reader.read('Recorder')).participants, [
        { id: 'b', name: 'Alex Kim', speaking: false }, { id: 'c', name: 'Robin Park', speaking: true },
        { id: 'd', name: 'Dial-in', speaking: false }
      ]);
      await page.locator('[aria-label="In call"]').evaluate(element => element.remove());
      const tiles = await reader.read('Recorder');
      assert.equal(tiles.panelOpen, false);
      assert.deepEqual(tiles.participants, [{ id: 'b', name: 'Alex Kim', speaking: false }]);
    } finally {
      await reader.close();
    }
  } finally {
    await browser.close();
  }
});
