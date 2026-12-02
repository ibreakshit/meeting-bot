import assert from 'node:assert/strict';
import { createServer, Server } from 'node:http';
import { test, TestContext } from 'node:test';
import timers from 'node:timers/promises';
import { chromium, Page } from 'playwright';
import { createLogger, transports } from 'winston';
import config from '../config';
import { closeBotBrowser } from '../lib/chromium';
import { GoogleMeetBot } from './GoogleMeetBot';
import { JoinParams } from './AbstractMeetBot';
import { BotStatus } from '../types';
import { WaitingAtLobbyRetryError } from '../error';

interface MeetFixtureBot {
  page: Page;
  joinMeeting(params: JoinParams & { pushState(status: BotStatus): void; scheduledEnd?: number }): Promise<void>;
  recordMeetingPage(): Promise<void>;
  dismissPostJoinPrompts(): Promise<void>;
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

async function startMeetFixture(t: TestContext, html: string | (() => string)): Promise<JoinParams> {
  const fixture = createServer((request, response) => {
    if (request.method === 'PATCH') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"success":true}');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(typeof html === 'string' ? html : html());
  });
  const fixturePort = await listen(fixture);
  t.after(() => new Promise<void>(resolve => {
    fixture.close(() => resolve());
    fixture.closeAllConnections();
  }));

  const portServer = createServer();
  const cdpPort = await listen(portServer);
  await new Promise<void>(resolve => portServer.close(() => resolve()));
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', `--remote-debugging-port=${cdpPort}`] });
  t.after(() => browser.close());

  const previousUrl = config.chromeCdpUrl;
  const previousJoinWait = config.joinWaitTime;
  const previousAuthUrl = config.authBaseUrlV2;
  config.chromeCdpUrl = `http://127.0.0.1:${cdpPort}`;
  config.joinWaitTime = 0.1;
  config.authBaseUrlV2 = `http://127.0.0.1:${fixturePort}`;
  t.after(() => { config.chromeCdpUrl = previousUrl; config.joinWaitTime = previousJoinWait; config.authBaseUrlV2 = previousAuthUrl; });

  return {
    url: `http://127.0.0.1:${fixturePort}/meet.google.com/join-fixture`, name: 'Meeting assistant',
    bearerToken: 'fixture-token', teamId: 'fixture-team', userId: 'fixture-user', timezone: 'UTC',
    uploader: {} as JoinParams['uploader'],
  };
}

test('repeated Meet blocks keep the job alive through ten minutes after calendar start', { timeout: 30_000 }, async t => {
  const attempts: number[] = [];
  const params = await startMeetFixture(t, () => {
    attempts.push(Date.now());
    return '<h1>You can’t join this video call</h1>';
  });
  let now = Date.parse('2026-12-01T11:58:00+09:00');
  const scheduledStart = now + 120_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(timers, 'setTimeout', async (delay: number) => { now += delay; });
  const bot = new GoogleMeetBot(createLogger({ silent: true }), 'scheduled-block-regression');
  const job = { ...params, scheduledStart, scheduledEnd: scheduledStart + 3_600_000 };

  await assert.rejects(bot.join(job), { name: 'GoogleMeetJoinBlockedError' });
  assert.ok(now >= scheduledStart + 600_000, 'a blocked job must survive through the retry window');
  assert.ok(attempts.some(at => at >= scheduledStart + 540_000), 'the bot should still try near the end of the window');
  assert.ok(attempts.slice(1).every((at, index) => at - attempts[index] >= 60_000), 'attempts must be spaced by at least a minute');
});

for (const message of ['Someone in the call denied your request to join', 'This video call has ended']) {
  test(`a previous block does not retry after Meet says "${message}"`, { timeout: 10_000 }, async t => {
    let attempts = 0;
    const params = await startMeetFixture(t, () => {
      attempts++;
      return attempts === 1 ? '<h1>You can’t join this video call</h1>' : `<h1>${message}</h1>`;
    });
    const wait = t.mock.method(timers, 'setTimeout', async () => undefined);
    const bot = new GoogleMeetBot(createLogger({ silent: true }), 'terminal-meet-regression');
    await assert.rejects(bot.join(params), { retryable: false });
    assert.equal(wait.mock.callCount(), 1);
    assert.equal(attempts, 2);
  });
}

test('a scheduled meeting end cuts short the Google Meet retry window', { timeout: 10_000 }, async t => {
  let attempts = 0;
  const params = await startMeetFixture(t, () => {
    attempts++;
    return '<h1>You can’t join this video call</h1>';
  });
  let now = Date.now();
  const scheduledEnd = now + 70_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(timers, 'setTimeout', async (delay: number) => { now += delay; });
  const bot = new GoogleMeetBot(createLogger({ silent: true }), 'scheduled-end-regression');
  await assert.rejects(bot.join({ ...params, scheduledStart: now - 60_000, scheduledEnd }), { retryable: false });
  assert.equal(now, scheduledEnd);
  assert.equal(attempts, 2);
});

for (const scenario of [
  { name: 'signed-in guests join without a name field', anonymous: false, devicePrompt: false, admissionPrompt: false },
  { name: 'anonymous guests fill their name despite a hidden search field', anonymous: true, devicePrompt: false, admissionPrompt: false },
  { name: 'anonymous guests can submit with the pre-join sign-in tip visible', anonymous: true, devicePrompt: false, admissionPrompt: false, signInTip: true },
  { name: 'signed-in guests dismiss the microphone permission prompt', anonymous: false, devicePrompt: true, admissionPrompt: false },
  { name: 'admitted guests complete the Gemini join confirmation before recording', anonymous: false, devicePrompt: false, admissionPrompt: true },
  { name: 'anonymous guests continue as guest before naming themselves', anonymous: true, devicePrompt: false, admissionPrompt: false, guestChooser: true },
  { name: 'Korean guests dismiss the device prompt and sign-in tip before asking to join', anonymous: true, devicePrompt: true, admissionPrompt: true, guestChooser: true, signInTip: true, korean: true, joinText: '참여 요청' },
  { name: 'Korean guests dismiss a device prompt that takes focus while they type their name', anonymous: true, devicePrompt: 'while typing', admissionPrompt: false, korean: true, joinText: '참여 요청' },
  { name: 'Korean guests recognize the call by its leave button once admitted', anonymous: true, devicePrompt: false, admissionPrompt: false, korean: true, joinText: '참여 요청', koreanCall: true },
  { name: 'guests can submit when Meet adds device status to the join accessible name', anonymous: true, devicePrompt: false, admissionPrompt: false, joinText: 'Ask to join', joinAccessibleName: 'Ask to join without microphone & camera' },
  { name: 'anonymous guests activate the German join button', anonymous: true, devicePrompt: false, admissionPrompt: false, joinText: 'Teilnahme erbitten' },
]) test(scenario.name, { timeout: 20_000 }, async t => {
  const params = await startMeetFixture(t, `<!doctype html><body>
      <div>signed-in-guest@example.com</div><h1>Ready to join?</h1>
      <input type="text" hidden aria-label="Search">
      ${scenario.guestChooser ? `<button id="guest" onclick="this.remove(); document.querySelector(\'#prejoin\').hidden = false">${scenario.korean ? '게스트로 계속' : 'Continue as guest'}</button><div id="prejoin" hidden>` : '<div>'}
      ${scenario.anonymous ? `<label>${scenario.korean ? '이름이 무엇인가요?' : 'Your name'} <input type="text" id="guest-name"></label>` : ''}
      ${scenario.devicePrompt === true ? `<div id="device-prompt" role="dialog"><button onclick="document.body.dataset.unexpectedActivation = 'true'">Use microphone</button><button onclick="this.parentElement.remove()">${scenario.korean ? '마이크 없이 계속' : 'Continue without microphone'}</button></div>` : ''}
      <button hidden>Ask to join</button>
      <button id="other" onclick="document.body.dataset.unexpectedActivation = 'true'">Other ways to join</button>
      <button ${scenario.anonymous ? 'disabled' : ''} id="join" ${scenario.joinAccessibleName ? `aria-label="${scenario.joinAccessibleName}"` : ''}>${scenario.joinText ?? 'Ask to join anyway'}</button></div>
      ${scenario.signInTip ? `<aside id="tip"><p>${scenario.korean ? 'Google 계정으로 로그인' : 'Sign in with your Google account'}</p><button onclick="this.parentElement.remove()">${scenario.korean ? '확인' : 'Got it'}</button></aside>` : ''}
      <script>
      let pointerEvents = 0;
      for (const type of ['pointermove', 'pointerdown', 'pointerup', 'wheel']) {
        document.addEventListener(type, () => pointerEvents++, true);
      }
      document.querySelector('#guest-name')?.addEventListener('input', event => {
        document.querySelector('#join').disabled = !event.target.value;
      });
      if (${JSON.stringify(scenario.devicePrompt)} === 'while typing') {
        // Meet can open its device prompt seconds after load and focus its first button.
        document.querySelector('#guest-name').addEventListener('input', () => setTimeout(() => {
          const prompt = document.createElement('div');
          prompt.id = 'device-prompt';
          prompt.setAttribute('role', 'dialog');
          prompt.innerHTML = '<button>마이크 사용</button><button>마이크 없이 계속</button>';
          prompt.firstChild.onclick = () => { document.body.dataset.unexpectedActivation = 'true'; };
          prompt.lastChild.onclick = () => prompt.remove();
          document.body.append(prompt);
          prompt.firstChild.focus();
        }, 0), { once: true });
      }
      document.addEventListener('click', event => {
        if (['join', 'confirm'].includes(event.target.id)) {
          document.body.dataset[event.target.id + 'Activation'] = JSON.stringify({
            trusted: event.isTrusted, detail: event.detail, pointerEvents,
          });
        }
      }, true);
      const enterCall = () => {
        document.body.dataset.admitted = 'true';
        // Korean guests see no People button, only the leave button.
        document.body.innerHTML = ${JSON.stringify(scenario.koreanCall
    ? '<button aria-label="통화에서 나가기">call_end</button>'
    : '<button aria-label="People - 2 joined">People</button><button aria-label="Leave call">Leave call</button>')};
      };
      document.querySelector('#join').onclick = () => {
        if (document.querySelector('#device-prompt, #tip')) return;
        document.body.dataset.guestName = document.querySelector('#guest-name')?.value || '';
        if (${scenario.admissionPrompt}) {
          document.body.innerHTML = '<p>Please wait until a meeting host brings you into the call</p><button aria-label="Leave call">Leave call</button><div role="dialog">Gemini is taking notes<button id="confirm">${scenario.korean ? '지금 참여' : 'Join now'}</button></div>';
          document.querySelector('#confirm').onclick = enterCall;
        } else enterCall();
      };</script>
    </body>`);
  const bot = new GoogleMeetBot(createLogger({ silent: true }), 'signed-in-join-regression') as unknown as MeetFixtureBot;
  // Exercise the actual join flow; recording and cloud uploads are outside this fixture.
  bot.recordMeetingPage = async () => {
    const page = bot.page;
    assert.equal(await page.locator('body').getAttribute('data-admitted'), 'true');
    assert.equal(await page.locator('body').getAttribute('data-unexpected-activation'), null);
    for (const button of scenario.admissionPrompt ? ['join', 'confirm'] : ['join']) {
      const activation = JSON.parse(await page.locator('body').getAttribute(`data-${button}-activation`) ?? '{}');
      assert.equal(activation.trusted, true, `${button} must receive a trusted activation`);
      assert.equal(activation.detail, 0, `${button} must be activated by keyboard`);
      assert.equal(activation.pointerEvents, 0, `no pointer input may occur before ${button}`);
    }
  };
  bot.dismissPostJoinPrompts = () => Promise.resolve();
  const states: BotStatus[] = [];
  try {
    await bot.joinMeeting({ ...params, ...(scenario.joinAccessibleName ? { scheduledEnd: Date.now() + 8000 } : {}), pushState: status => states.push(status) });
    assert.deepEqual(states, ['joined', 'finished']);
    assert.equal(await bot.page.locator('body').getAttribute('data-guest-name'), scenario.anonymous ? 'Meeting assistant' : '');
  } finally {
    await closeBotBrowser(bot.page);
  }
});

for (const stage of ['pre-join', 'lobby'] as const) {
  test(`Google Meet ends the attempt when a block page appears during ${stage}`, { timeout: 10_000 }, async t => {
    const message = 'You can’t join this video call';
    const button = stage === 'pre-join' ? 'Continue as guest' : 'Ask to join';
    const params = await startMeetFixture(t, `<!doctype html><body>
      <button onclick="this.hidden = true; document.querySelector('section').hidden = false">${button}</button>
      <section hidden><h1>${message}</h1><p>${'Diagnostic text. '.repeat(40)}</p></section>
    </body>`);
    const logger = createLogger({ transports: [new transports.Console({ silent: true })] });
    const entries: Array<{ url?: string; bodyText?: string }> = [];
    logger.on('data', entry => entries.push(entry));
    const bot = new GoogleMeetBot(logger, 'blocked-join-regression') as unknown as MeetFixtureBot;
    try {
      await assert.rejects(bot.joinMeeting({ ...params, pushState: () => assert.fail('A blocked bot must not join') }), {
        name: 'GoogleMeetJoinBlockedError', retryable: true,
      });
      const failure = entries.find(entry => entry.bodyText?.startsWith(message));
      assert.equal(failure?.url, params.url);
      assert.equal(failure?.bodyText?.length, 300);
    } finally {
      await closeBotBrowser(bot.page);
    }
  });
}

test('an unreachable join control logs focus and leaves the attempt retryable', { timeout: 10_000 }, async t => {
  const params = await startMeetFixture(t, `<!doctype html><body>
    <button>Other ways to join</button>
    <button tabindex="-1" onclick="document.body.dataset.submitted = 'yes'">Join now</button>
  </body>`);
  const logger = createLogger({ transports: [new transports.Console({ silent: true })] });
  const entries: Array<{ message?: string; url?: string; bodyText?: string; focused?: unknown }> = [];
  logger.on('data', entry => entries.push(entry));
  const bot = new GoogleMeetBot(logger, 'unreachable-join-control') as unknown as MeetFixtureBot;
  try {
    await assert.rejects(bot.joinMeeting({ ...params, pushState: () => assert.fail('The bot must not join') }),
      error => error instanceof WaitingAtLobbyRetryError && error.retryable);

    const failure = entries.find(entry => entry.message === 'Google Meet keyboard step failed');
    assert.equal(failure?.url, params.url);
    assert.match(failure?.bodyText ?? '', /Other ways to join/);
    assert.ok(failure && Object.prototype.hasOwnProperty.call(failure, 'focused'));
    assert.equal(await bot.page.locator('body').getAttribute('data-submitted'), null);
  } finally {
    await closeBotBrowser(bot.page);
  }
});
