import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createLogger } from 'winston';
import config from '../config';
import * as chromiumLib from '../lib/chromium';
import { MicrosoftTeamsBot } from './MicrosoftTeamsBot';
import { JoinParams } from './AbstractMeetBot';
import { BotStatus } from '../types';

function fixture({ launcher, name, join, lobby, leave, close }: Record<string, string>) {
  return `<!doctype html><body>
  <button id="launcher" onclick="this.remove(); document.querySelector('#prejoin').hidden = false">${launcher}</button>
  <div id="prejoin" hidden>
    <input id="name" aria-label="${name}">
    <input id="camera" type="checkbox" role="switch" data-tid="toggle-video" checked aria-label="Turn camera off">
    <input id="mic" type="checkbox" role="switch" data-tid="toggle-mute" checked aria-label="Mute microphone">
    <button id="join" onclick="joinCall()">${join}</button>
  </div>
  <script>
    function joinCall() {
      document.body.dataset.guestName = document.querySelector('#name').value;
      document.body.dataset.camera = document.querySelector('#camera').checked;
      document.body.dataset.mic = document.querySelector('#mic').checked;
      document.querySelector('#prejoin').remove();
      document.body.insertAdjacentHTML('beforeend', '<div id="lobby"><p>${lobby}</p><button>${leave}</button></div>');
      setTimeout(() => {
        document.querySelector('#lobby').remove();
        document.body.insertAdjacentHTML('beforeend',
          '<button id="leave">${leave}</button><button id="close" aria-label="${close}" onclick="this.remove()">x</button>');
      }, 1200);
    }
    window.clicks = [];
    let moves = 0;
    for (const type of ['pointermove', 'pointerdown', 'pointerup', 'wheel']) addEventListener(type, () => moves++, true);
    addEventListener('click', e => { clicks.push({ id: e.target.id, trusted: e.isTrusted, detail: e.detail, moves }); }, true);
  </script></body>`;
}

const labels = {
  English: { launcher: 'Continue on this browser', name: 'Your name', join: 'Join now', lobby: 'Waiting in the lobby', leave: 'Leave', close: 'Close' },
  Korean: { launcher: '이 브라우저에서 계속', name: '이름', join: '지금 참가', lobby: '로비에서 대기', leave: '나가기', close: '닫기' },
};

const savedPrejoin = readFileSync(join(__dirname, 'fixtures', 'teams-prejoin-toolbar.html'), 'utf8');

const variants = [
  ...Object.entries(labels).map(([locale, text]) => ({
    locale,
    html: fixture(text),
    activated: ['launcher', 'camera', 'mic', 'join', 'close'],
    arrowFrom: undefined,
  })),
  {
    locale: 'Teams personal video toolbar',
    html: savedPrejoin,
    activated: ['camera', 'mic', 'prejoin-join-button'],
    arrowFrom: 'Open video options',
  },
  {
    locale: 'Teams personal with mic already off',
    html: savedPrejoin.replace('title="Mute mic (Ctrl+Shift+M)" checked', 'title="Unmute mic (Ctrl+Shift+M)"'),
    activated: ['camera', 'prejoin-join-button'],
    arrowFrom: 'Open video options',
  },
];

for (const { locale, html, activated, arrowFrom } of variants) {
  test(`Teams guests open prejoin, set devices and join by keyboard (${locale})`, { timeout: 60_000 }, async t => {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    // Teams launches a local Chrome for X11 capture; swap in a headless page with the fixture routed.
    const createBrowserContext = chromiumLib.default;
    Object.assign(chromiumLib, { default: async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await page.route('https://teams.microsoft.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
      return page;
    } });
    t.after(() => Object.assign(chromiumLib, { default: createBrowserContext }));

    const previous = { wait: config.joinWaitTime, stabilize: config.teamsAudioStabilizationMs, prewarm: config.teamsPrewarmEnabled };
    Object.assign(config, { joinWaitTime: 0.2, teamsAudioStabilizationMs: 0, teamsPrewarmEnabled: false });
    t.after(() => Object.assign(config, previous));

    const bot = new MicrosoftTeamsBot(createLogger({ silent: true }), 'teams-keyboard-fixture') as unknown as {
      page: import('playwright').Page;
      joinMeeting(params: JoinParams & { pushState(status: BotStatus): void }): Promise<void>;
      recordMeetingPageWithFFmpeg(): Promise<void>;
    };
    type Click = { id: string; trusted: boolean; detail: number; moves: number };
    let clicks: Click[] = [];
    let dataset: Record<string, string | undefined> = {};
    // ffmpeg recording and uploads are outside this fixture; capture what the join left behind instead.
    bot.recordMeetingPageWithFFmpeg = async () => {
      assert.equal(await bot.page.locator('#lobby').count(), 0, 'Recording must wait until admission');
      clicks = await bot.page.evaluate(() => (window as unknown as { clicks: Click[] }).clicks);
      dataset = await bot.page.evaluate(() => ({ ...document.body.dataset }));
    };
    const states: BotStatus[] = [];
    await bot.joinMeeting({
      url: 'https://teams.microsoft.com/meet/123', name: 'Meeting assistant',
      bearerToken: 'fixture-token', teamId: 'fixture-team', userId: 'fixture-user', timezone: 'UTC',
      uploader: {} as JoinParams['uploader'], pushState: status => states.push(status),
    });

    assert.deepEqual(states, ['joined', 'finished']);
    assert.deepEqual([dataset.guestName, dataset.camera, dataset.mic], ['Meeting assistant', 'false', 'false']);
    assert.deepEqual(clicks.map(click => click.id), activated);
    assert.equal(dataset.arrowFrom, arrowFrom);
    for (const click of clicks) {
      assert.equal(click.trusted, true, `${click.id} must receive a trusted click`);
      assert.equal(click.detail, 0, `${click.id} must receive keyboard activation`);
      assert.equal(click.moves, 0, `${click.id} must receive zero pointer events`);
    }
  });
}
