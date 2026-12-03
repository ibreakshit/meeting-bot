import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { startMeetCapture } from './googleMeetCapture';

const sidecarUrl = process.env.CHROME_STAGE_TEST_CDP;
test('Meet capture excludes the People panel while tiles and presentation reflow',
  { timeout: 30000, skip: !sidecarUrl && 'Set CHROME_STAGE_TEST_CDP to the headed Chrome sidecar' }, async t => {
  const browser = await chromium.connectOverCDP(sidecarUrl!);
  const context = await browser.newContext({ viewport: null });
  t.after(async () => {
    await context.close();
    await browser.close();
  });
  const page = await context.newPage();
  const url = 'http://127.0.0.1:30300';
  await page.route(url + '/', route => route.fulfill({ contentType: 'text/html', body: `
    <style>
      body { margin: 0; display: flex; height: 100vh; background: #f00; }
      main { flex: 1; background: #0f0; }
      aside { width: 240px; background: #f00; }
      main::after { content: ""; display: block; width: 24px; height: 24px; background: #000; animation: slide 1s infinite alternate; }
      @keyframes slide { to { transform: translateX(300px); } }
      main[data-presenting] { background: #00f; }
    </style>
    <main><div data-participant-id="host" data-tile-media-id="host"></div></main>
    <aside hidden>People</aside>
  ` }));
  await page.goto(url);
  await page.keyboard.press('Tab');
  const capture = await page.evaluateHandle(startMeetCapture);
  t.after(() => capture.dispose().catch(() => undefined));

  const video = await capture.evaluateHandle(async capture => {
    if (!capture) throw new Error('No capture stream');
    const { stream } = capture;
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    return video;
  });
  const frame = async (target: number) => video.evaluate((video, target) => new Promise<number[]>((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 9;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const deadline = performance.now() + 4000;
    const sample = () => {
      context.drawImage(video, 0, 0, 16, 9);
      const pixels = context.getImageData(0, 0, 16, 9).data;
      const hasStage = pixels.some((value, i) => i % 4 === target && value > 200);
      const hasPanel = pixels.some((value, i) => i % 4 === 0 && value > 100);
      if (hasStage && !hasPanel) resolve([video.videoWidth, video.videoHeight]);
      else if (performance.now() > deadline) reject(new Error('Expected a stage frame without the red panel'));
      else requestAnimationFrame(sample);
    };
    sample();
  }), target);

  const size = await frame(1);
  await page.evaluate(() => {
    document.querySelector('aside')?.removeAttribute('hidden');
    document.querySelector('main')?.setAttribute('data-presenting', '');
  });
  assert.deepEqual(await frame(2), size);
  await page.locator('main').evaluate(stage => {
    const replacement = stage.cloneNode(true) as HTMLElement;
    replacement.removeAttribute('data-presenting');
    stage.replaceWith(replacement);
  });
  assert.deepEqual(await frame(1), size);
  await capture.evaluate(capture => capture?.stop());
  assert.equal(await capture.evaluate(capture => capture?.stream.getVideoTracks()[0].readyState), 'ended');
});

test('Meet capture keeps the original tracks and warns when the stage cannot be found', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      const audio = new AudioContext().createMediaStreamDestination().stream.getAudioTracks()[0];
      const stream = new MediaStream([...canvas.captureStream().getVideoTracks(), audio]);
      Object.defineProperty(navigator, 'mediaDevices', { value: { getDisplayMedia: async () => stream } });
    });
    const warning = page.waitForEvent('console', message => message.type() === 'warning');
    const capture = await page.evaluateHandle(startMeetCapture);
    assert.match((await warning).text(), /stage.*full tab/i);
    assert.ok(await capture.evaluate(async capture => {
      if (!capture) return false;
      const { stream, stop } = capture;
      const original = await navigator.mediaDevices.getDisplayMedia();
      const same = original === stream && stream.getAudioTracks().length === 1;
      stop();
      return same && stream.getTracks().every(track => track.readyState === 'ended');
    }));
  } finally {
    await browser.close();
  }
});
