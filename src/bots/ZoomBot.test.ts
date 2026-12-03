import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createLogger } from 'winston';
import config from '../config';
import { ZoomBot } from './ZoomBot';
import { JoinParams } from './AbstractMeetBot';
import { BotStatus } from '../types';
import { UnsupportedMeetingError } from '../error';

// Logs every trusted/untrusted click with the pointer moves that led to it; sessionStorage survives navigation and is shared with the same-origin iframe.
const clickLog = `<script>
  let moves = 0;
  for (const type of ['pointermove', 'pointerdown', 'pointerup', 'wheel']) addEventListener(type, () => moves++, true);
  addEventListener('click', e => {
    const log = JSON.parse(sessionStorage.clicks || '[]');
    log.push({ id: e.target.closest('[id]')?.id, trusted: e.isTrusted, detail: e.detail, moves });
    sessionStorage.clicks = JSON.stringify(log);
    moves = 0;
  }, true);
</script>`;

const pages: Record<string, string> = {
  '/j/123': `<!doctype html><body>${clickLog}
    <button id="cookies" style="position:fixed;left:40px;bottom:40px" onclick="this.remove()">Accept Cookies</button>
    <button id="browser" onclick="location.href = '/wc/123/join'" style="position:absolute;left:700px;top:300px">Join from browser</button></body>`,
  '/wc/123/join': `<!doctype html><body style="margin:0">${clickLog}<iframe id="webclient" src="/wc/frame" style="width:1200px;height:700px;border:0"></iframe></body>`,
  '/wc/frame': `<!doctype html><body>${clickLog}
    <div id="prompt" style="position:absolute;left:300px;top:400px"><p>Do you want people to see you in the meeting?</p>
      <button id="continue" onclick="document.querySelector('#prompt').remove()">Continue without microphone and camera</button></div>
    <div class="grecaptcha-badge">
      <iframe title="reCAPTCHA" src="about:blank"></iframe>
    </div>
    <p>Zoom is protected by reCAPTCHA and their Privacy Policy and Terms of Service apply.</p>
    <input type="text" id="name" style="position:absolute;left:100px;top:100px;width:220px">
    <button id="join" style="position:absolute;left:800px;top:200px" onclick="
      if (document.querySelector('#prompt')) return;
      document.body.dataset.guestName = document.querySelector('#name').value;
      document.body.insertAdjacentHTML('beforeend', '<div id=wc-footer>2 participants</div>');">Join</button></body>`,
};

// Links without an embedded pwd: Zoom puts a passcode field above the name, after a hidden text input.
const passcodeFrame = `<!doctype html><body>${clickLog}
  <input type="text" class="hideme" hidden>
  <label style="position:absolute;left:100px;top:60px">Meeting Passcode <input type="text" id="input-for-pwd"></label>
  <label style="position:absolute;left:100px;top:160px">Your Name <input type="text" id="input-for-name"></label>
  <button id="join" style="position:absolute;left:800px;top:200px" onclick="
    if (document.querySelector('#input-for-pwd').value !== '910449') return;
    document.body.dataset.guestName = document.querySelector('#input-for-name').value;
    document.body.insertAdjacentHTML('beforeend', '<div id=wc-footer>2 participants</div>');">Join</button></body>`;

type Click = { id?: string; trusted: boolean; detail: number; moves: number };
type FixtureBot = { page: import('playwright').Page; joinMeeting(params: JoinParams & { pushState(status: BotStatus): void }): Promise<void>; recordMeetingPage(): Promise<void> };

async function zoomFixture(t: import('node:test').TestContext, frame: string, launcher = pages['/j/123'],
  registerRoutes?: (context: import('playwright').BrowserContext) => Promise<void>) {

  const portServer = createServer();
  await new Promise<void>(resolve => portServer.listen(0, '127.0.0.1', resolve));
  const address = portServer.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>(resolve => portServer.close(() => resolve()));
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', `--remote-debugging-port=${address.port}`] });
  t.after(() => browser.close());
  const connection = await chromium.connectOverCDP(`http://127.0.0.1:${address.port}`);
  t.after(() => connection.close());
  await connection.contexts()[0].route('https://zoom.us/**', route => {
    const path = new URL(route.request().url()).pathname;
    const body = path === '/wc/frame' ? frame : path === '/j/123' ? launcher : pages[path];
    return body ? route.fulfill({ contentType: 'text/html; charset=utf-8', body }) : route.fulfill({ status: 404, body: '' });
  });

  await registerRoutes?.(connection.contexts()[0]);

  const previous = { cdp: config.chromeCdpUrl, wait: config.joinWaitTime };
  config.chromeCdpUrl = `http://127.0.0.1:${address.port}`;
  config.joinWaitTime = 0.2;
  t.after(() => { config.chromeCdpUrl = previous.cdp; config.joinWaitTime = previous.wait; });

  const bot = new ZoomBot(createLogger({ silent: true }), 'zoom-keyboard-fixture') as unknown as FixtureBot;
  const result = { clicks: [] as Click[], guestName: undefined as string | undefined, states: [] as BotStatus[] };
  // Recording and uploads are outside this fixture; capture what the join left behind instead.
  bot.recordMeetingPage = async () => {
    result.clicks = JSON.parse(await bot.page.evaluate(() => sessionStorage.clicks || '[]'));
    const client = bot.page.frames().find(frame => frame.name() === 'webclient') ?? bot.page;
    result.guestName = await client.locator('body').getAttribute('data-guest-name') ?? undefined;
  };
  const join = (passcode?: string) => bot.joinMeeting({
    url: 'https://zoom.us/j/123', name: 'Meeting assistant', passcode,
    bearerToken: 'fixture-token', teamId: 'fixture-team', userId: 'fixture-user', timezone: 'UTC',
    uploader: {} as JoinParams['uploader'], pushState: status => result.states.push(status),
  });
  return { bot, result, join };
}

test('zoom guests reach the web client with keyboard input only', { timeout: 60_000 }, async t => {
  const { bot, result, join } = await zoomFixture(t, pages['/wc/frame']);
  await join();

  assert.deepEqual(result.states, ['joined', 'finished']);
  assert.equal(result.guestName, 'Meeting assistant');
  const { clicks } = result;
  assert.deepEqual(clicks.map(click => click.id).filter(id => id !== 'join'), ['cookies', 'browser', 'continue']);
  assert.equal(clicks.filter(click => click.id === 'join').length, 1, 'join is clicked once');
  for (const click of clicks) {
    assert.equal(click.trusted, true, `${click.id} must receive a trusted click`);
    assert.equal(click.moves, 0);
    assert.equal(click.detail, 0, `${click.id} must receive keyboard activation`);
  }
  await bot.page.close();
});

test('zoom guests enter the passcode before their name when the link has none', { timeout: 60_000 }, async t => {
  const { bot, result, join } = await zoomFixture(t, passcodeFrame);
  await join('910449');

  assert.deepEqual(result.states, ['joined', 'finished']);
  assert.equal(result.guestName, 'Meeting assistant');
  assert.deepEqual(result.clicks.map(click => click.id), ['cookies', 'browser', 'join']);
  await bot.page.close();
});

test('zoom fails fast when a meeting asks for a passcode the job did not provide', { timeout: 60_000 }, async t => {
  const { bot, result, join } = await zoomFixture(t, passcodeFrame);
  await assert.rejects(join(), (error: Error) => error instanceof UnsupportedMeetingError && /requires a passcode/.test(error.message));
  assert.deepEqual(result.states, []);
  // The name must never be typed into the passcode field, which comes first in the form.
  assert.equal(await bot.page.frameLocator('iframe#webclient').locator('#input-for-pwd').inputValue(), '');
  await bot.page.close();
});

test('Zoom joins a Korean launcher and waiting room and connects computer audio by keyboard', { timeout: 30_000 }, async t => {
  const { bot, result, join } = await zoomFixture(t, `<!doctype html><body>${clickLog}
    <label>이름 <input type="text"></label>
    <button id="join" onclick="
      document.body.dataset.guestName = document.querySelector('input').value;
      document.querySelector('label').remove();
      this.remove();
      document.body.insertAdjacentHTML('beforeend', '<div id=lobby><p>대기실</p><button>나가기</button></div>');
      setTimeout(() => {
        document.querySelector('#lobby').remove();
        document.body.insertAdjacentHTML('beforeend', '<button id=audio>컴퓨터 오디오로 참가</button><button>나가기</button>');
        document.querySelector('#audio').onclick = event => event.target.remove();
      }, 2500);">참가</button></body>`, `<!doctype html><body>${clickLog}
      <a id="browser" href="/wc/123/join">브라우저에서 참가</a></body>`);
  await join();
  assert.deepEqual(result.states, ['joined', 'finished']);
  assert.equal(result.guestName, 'Meeting assistant');
  assert.deepEqual(result.clicks.map(({ id, detail, moves }) => [id, detail, moves]), [
    ['browser', 0, 0], ['join', 0, 0], ['audio', 0, 0],
  ]);
  await bot.page.close();
});

for (const [wall, expected] of [
  ['<h1>Sign in to join this meeting</h1>', /requires sign-in/],
  ['<h1>사람인지 확인</h1><iframe title="reCAPTCHA"></iframe>', /requires CAPTCHA/],
] as const) {
  test(`Zoom stops at a join wall (${expected.source})`, { timeout: 20_000 }, async t => {
    const { bot, result, join } = await zoomFixture(t, `<!doctype html><body>${wall}</body>`);
    await assert.rejects(join(), (error: Error) => error instanceof UnsupportedMeetingError && expected.test(error.message));
    assert.deepEqual(result.states, []);
    await bot.page.close();
  });
}

test('Zoom applies the meeting device permissions before a regional client opens its mouse-only prompt', { timeout: 30_000 }, async t => {
  const html = readFileSync(joinPath(__dirname, 'fixtures', 'zoom-device-prompt.html'), 'utf8').replace('<body>', `<body>${clickLog}`);
  const launcher = '<a href="https://app.zoom.us/wc/frame">Join from your browser</a>';
  const { bot, result, join } = await zoomFixture(t, '', launcher, async context => {
    await context.route('https://app.zoom.us/wc/frame', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
    await context.route('https://us06st1.zoom.us/web_client/fixture.js', route => route.fulfill({
      contentType: 'application/javascript',
      body: `(async () => {
        const dialog = document.querySelector('[role=dialog]');
        const dismiss = dialog.querySelector('[role=button]');
        dismiss.addEventListener('click', () => dialog.remove());
        document.addEventListener('keydown', event => {
          if (event.target !== dismiss) return;
          document.body.dataset.promptFocus = [event.target.getAttribute('role'), event.target.textContent.trim(), event.key].join('|');
        });
        const permissions = await Promise.all(['camera', 'microphone'].map(name => navigator.permissions.query({ name })));
        document.body.dataset.mediaPermissions = permissions.map(permission => permission.state).join(',');
        if (permissions.every(permission => permission.state === 'granted')) dialog.remove();
        document.querySelector('#join').onclick = () => {
          if (dialog.isConnected || document.querySelector('#input-for-pwd').value !== '910449') return;
          document.body.dataset.guestName = document.querySelector('#input-for-name').value;
          document.body.insertAdjacentHTML('beforeend', '<div id=wc-footer>2 participants</div>');
        };
      })();`,
    }));
  });
  try {
    await join('910449');
  } catch (error) {
    const state = await bot.page.locator('body').evaluate(element => ({
      media: element.dataset.mediaPermissions, promptFocus: element.dataset.promptFocus,
    }));
    assert.fail(`${String(error)}
${JSON.stringify(state)}`);
  }
  assert.deepEqual(result.states, ['joined', 'finished']);
  assert.equal(result.guestName, 'Meeting assistant');
  assert.equal(await bot.page.locator('body').getAttribute('data-media-permissions'), 'granted,granted');
  const clicks: Click[] = await bot.page.locator('body').evaluate(() => JSON.parse(sessionStorage.clicks || '[]'));
  assert.deepEqual(clicks, [{ id: 'join', trusted: true, detail: 0, moves: 0 }]);
  await bot.page.close();
});

test('Zoom mutes by keyboard when the saved audio button offers microphone recovery', { timeout: 30_000 }, async t => {
  const html = readFileSync(joinPath(__dirname, 'fixtures', 'zoom-audio-controls.html'), 'utf8').replace('<body>', `<body>${clickLog}`);
  const { bot, result, join } = await zoomFixture(t, html);
  await join();
  const client = bot.page.frameLocator('#webclient');
  assert.deepEqual(result.states, ['joined', 'finished']);
  assert.equal(await client.locator('body').getAttribute('data-muted'), 'yes');
  assert.equal(await client.locator('body').getAttribute('data-requested-microphone'), null);
  assert.equal(await client.locator('#people').isVisible(), false);
  assert.deepEqual(result.clicks.slice(-4).map(({ id, trusted, detail, moves }) => [id, trusted, detail, moves]), [
    ['join', true, 0, 0], ['participants', true, 0, 0], ['mute', true, 0, 0], ['participants', true, 0, 0],
  ]);
  await bot.page.close();
});
