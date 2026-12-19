import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';

const image = process.env.CHROME_SIDECAR_TEST_IMAGE || 'meeting-bot-chrome:local';

function docker(...args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function logs(container: string): string {
  const result = spawnSync('docker', ['logs', container], { encoding: 'utf8', timeout: 5000 });
  return result.stdout + result.stderr;
}

async function waitForChrome(container: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const state = JSON.parse(docker('inspect', '--format', '{{json .State}}', container));
    if (!state.Running) assert.fail(`Chrome sidecar exited: ${logs(container)}`);
    try {
      const version = JSON.parse(docker('exec', container, 'curl', '-fsS', '--max-time', '1', 'http://127.0.0.1:9223/json/version'));
      assert.match(version.Browser, /^Chrome\//);
      assert.match(version.webSocketDebuggerUrl, /^ws:/);
      return;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  assert.fail(`Chrome did not become ready: ${logs(container)}`);
}

test('Chrome sidecar with a persistent profile recovers after graceful restarts and abrupt host shutdowns', { timeout: 90_000 }, async t => {
  const container = `meeting-bot-chrome-restart-test-${randomUUID()}`;
  const volume = `${container}-profile`;
  docker('volume', 'create', volume);
  t.after(() => { docker('rm', '--force', container); docker('volume', 'rm', volume); });
  function startContainer(): void {
    docker('run', '--detach', '--name', container, '--shm-size', '1g', '--env', 'CHROME_USER_DATA_DIR=/tmp/chrome-profile',
      '--mount', `type=volume,source=${volume},target=/tmp/chrome-profile`,
      '--mount', `type=bind,source=${resolve('scripts/start-chrome-cdp.sh')},target=/usr/local/bin/start-chrome-cdp,readonly`, image);
  }
  startContainer();
  await waitForChrome(container);

  // Preserve a profile value so recovery cannot pass by discarding browser state.
  docker('exec', container, 'bash', '-c', 'echo preserved > /tmp/chrome-profile/restart-test');
  docker('stop', '--time', '10', container);
  docker('start', container);
  await waitForChrome(container);

  // SIGKILL leaves the writable container filesystem intact, as an abrupt reboot does.
  for (let restart = 0; restart < 3; restart++) {
    // A previous compositor's PID can now belong to PID 1 in the restarted container.
    docker('exec', container, 'bash', '-c', 'echo 1 > /run/user/1001/wayland-0.lock');
    docker('kill', '--signal', 'KILL', container);
    docker('start', container);
    await waitForChrome(container);
  }
  assert.equal(docker('exec', container, 'cat', '/tmp/chrome-profile/restart-test'), 'preserved');

  // A failed display must terminate the sidecar so Docker's restart policy can recover it.
  docker('exec', container, 'pkill', '-x', 'mutter');
  docker('wait', container);
  docker('start', container);
  await waitForChrome(container);

  // Recreating a container changes its hostname but must preserve its private profile.
  docker('kill', '--signal', 'KILL', container);
  docker('rm', container);
  startContainer();
  await waitForChrome(container);
  assert.equal(docker('exec', container, 'cat', '/tmp/chrome-profile/restart-test'), 'preserved');
  assert.doesNotMatch(logs(container), /wait: .*no such job/);
});

test('Chrome sidecar keeps meeting pages clickable when they try to launch a desktop app', { timeout: 60_000 }, async t => {
  const container = `meeting-bot-chrome-protocol-test-${randomUUID()}`;
  t.after(() => { docker('rm', '--force', container); });
  docker('run', '--detach', '--name', container, '--shm-size', '1g', '--publish', '127.0.0.1::9223',
    '--mount', `type=bind,source=${resolve('scripts/start-chrome-cdp.sh')},target=/usr/local/bin/start-chrome-cdp,readonly`, image);
  await waitForChrome(container);
  const port = docker('port', container, '9223/tcp').split('\n')[0].split(':').pop();
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  t.after(() => browser.close());
  const page = await browser.contexts()[0].newPage();
  // Zoom's /j/ page opens zoommtg:// on load. Without the auto-launch policy Chrome shows a
  // tab-modal "Open xdg-open?" dialog that silently drops every click sent to the page.
  await page.route('https://zoom.example/**', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <button style="position:absolute;left:100px;top:100px;width:200px;height:60px" onclick="document.body.dataset.clicked = 'yes'">Join from browser</button>
    <script>setTimeout(() => { location.href = 'zoommtg://zoom.us/join?confno=1'; }, 100);</script>` }));
  await page.goto('https://zoom.example/j/1');
  await page.waitForTimeout(1500);
  await page.click('button');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('body').getAttribute('data-clicked'), 'yes', 'a protocol launch prompt must not swallow page clicks');
});

test('Chrome sidecar presents m5\'s stock Linux Chrome to pages, frames, workers and service workers', { timeout: 90_000 }, async t => {
  const container = `meeting-bot-chrome-identity-test-${randomUUID()}`;
  t.after(() => { docker('rm', '--force', container); });
  docker('run', '--detach', '--name', container, '--shm-size', '1g', '--publish', '127.0.0.1::9223',
    '--mount', `type=bind,source=${resolve('scripts/start-chrome-cdp.sh')},target=/usr/local/bin/start-chrome-cdp,readonly`, image);
  await waitForChrome(container);
  // Each start gets a new, empty profile, as in m5's reference run.
  docker('exec', container, 'bash', '-c', 'echo stale > /tmp/chrome-session/restart-test');
  docker('restart', '--time', '10', container);
  await waitForChrome(container);
  assert.equal(docker('exec', container, 'bash', '-c', 'test -e /tmp/chrome-session/restart-test && echo kept || echo fresh'), 'fresh');

  const port = docker('port', container, '9223/tcp').split('\n')[0].split(':').pop();
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  t.after(() => browser.close());
  // As the worker opens it: no viewport or media emulation.
  const context = await browser.newContext({ viewport: null, colorScheme: null, reducedMotion: null, forcedColors: null });
  const page = await context.newPage();
  let headers: Record<string, string> = {};
  await page.route('https://identity.example/**', async route => {
    headers = await route.request().allHeaders();
    await route.fulfill({ contentType: 'text/html', body: `<!doctype html>
      <script>
        const read = () => ({ userAgent: navigator.userAgent, platform: navigator.platform, uaPlatform: navigator.userAgentData.platform,
          cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory, languages: navigator.languages,
          locale: Intl.DateTimeFormat().resolvedOptions().locale, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
        window.identity = { page: read(), doNotTrack: navigator.doNotTrack, webgl: !!document.createElement('canvas').getContext('webgl'),
          screen: [screen.width, screen.height, screen.availWidth, screen.availHeight],
          media: ['(prefers-color-scheme: dark)', '(pointer: fine)', '(hover: hover)'].map(query => matchMedia(query).matches) };
        navigator.mediaDevices.enumerateDevices().then((devices) => { window.identity.devices = devices.map((device) => device.kind); });
        const worker = new Worker(URL.createObjectURL(new Blob([\`const read = \${read}; postMessage(read());\`])));
        worker.onmessage = (event) => { window.identity.worker = event.data; };
      </script>
      <iframe srcdoc="<script>parent.identity.frame = { userAgent: navigator.userAgent, platform: navigator.platform }</script>"></iframe>` });
  });
  await page.goto('https://identity.example/');
  const identity = await page.waitForFunction(() => {
    const value = (window as any).identity;
    return value && value.worker && value.frame && value.devices && value;
  }, null, { timeout: 15_000 }).then(handle => handle.jsonValue());

  const linux = { userAgent: identity.page.userAgent, platform: 'Linux x86_64' };
  assert.match(identity.page.userAgent, /^Mozilla\/5\.0 \(X11; Linux x86_64\) .* Chrome\/158\.0\.0\.0 Safari\/537\.36$/);
  assert.deepEqual(identity.page, { ...linux, uaPlatform: 'Linux', cores: 32, memory: 32, languages: ['en-US', 'en'],
    locale: 'en-US', timeZone: 'Asia/Seoul' });
  assert.deepEqual(identity.worker, identity.page);
  assert.deepEqual(identity.frame, linux);
  assert.equal(identity.doNotTrack, null);
  assert.deepEqual(identity.screen, [2560, 1440, 2560, 1440]);
  // Chrome uses the real maximized window and viewport provided by Mutter.
  await page.waitForFunction(() => outerWidth === screen.availWidth && outerHeight === screen.availHeight);
  const windowSize = await page.evaluate(() => ({ outerWidth, outerHeight, innerWidth, innerHeight, devicePixelRatio }));
  assert.deepEqual([windowSize.outerWidth, windowSize.outerHeight, windowSize.innerWidth, windowSize.devicePixelRatio], [2560, 1440, 2560, 1]);
  assert.ok(windowSize.innerHeight > 0 && windowSize.innerHeight < windowSize.outerHeight);
  assert.deepEqual(identity.media, [true, true, true], 'dark appearance and a mouse, as on m5');
  assert.equal(identity.webgl, false, 'hardware acceleration off, as in m5\'s reference run');
  assert.deepEqual(identity.devices, ['audiooutput'], 'a speaker and no microphone or camera, as on m5');
  assert.equal(headers['sec-ch-ua-platform'], '"Linux"');
  assert.equal(headers['user-agent'], identity.page.userAgent);
  assert.equal(headers['dnt'], undefined);

  // Service workers run outside the page and must report the same Chrome. Serve one
  // from the sidecar's own localhost, a secure origin.
  docker('exec', container, 'bash', '-c', `mkdir -p /tmp/sw-fixture && cd /tmp/sw-fixture &&
    echo "<script>navigator.serviceWorker.onmessage = (event) => { window.sw = event.data; };
      navigator.serviceWorker.register('sw.js');</script>" > index.html &&
    echo "self.oninstall = () => self.skipWaiting();
      self.onactivate = (event) => event.waitUntil(self.clients.claim().then(() => self.clients.matchAll()).then((clients) =>
        clients.forEach((client) => client.postMessage({ userAgent: navigator.userAgent, platform: navigator.platform, uaPlatform: navigator.userAgentData.platform }))));" > sw.js`);
  docker('exec', '--detach', container, 'python3', '-m', 'http.server', '8000', '--bind', '127.0.0.1', '--directory', '/tmp/sw-fixture');
  const serviceWorker = await (async () => {
    for (let tries = 0; tries < 50; tries++) {
      if (await page.goto('http://127.0.0.1:8000/').then(response => response?.ok(), () => false)) {
        return await page.waitForFunction(() => (window as any).sw, null, { timeout: 15_000 }).then(handle => handle.jsonValue());
      }
      await page.waitForTimeout(100);
    }
    assert.fail('the service worker fixture did not start');
  })();
  assert.deepEqual(serviceWorker, { ...linux, uaPlatform: 'Linux' });
  await browser.close();

  // Without its mouse the session would no longer match m5: the sidecar must stop.
  docker('exec', container, 'pkill', '-f', 'virtual-pointer');
  docker('wait', container);
  assert.equal(docker('inspect', '--format', '{{.State.Running}}', container), 'false');
});
