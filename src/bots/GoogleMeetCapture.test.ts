import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { startMeetCapture } from './googleMeetCapture';

const sidecarUrl = process.env.CHROME_STAGE_TEST_CDP;
test('Meet capture excludes People during its opening animation and stage replacement',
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
      aside { position: absolute; inset: 0 0 0 auto; width: 240px; background: #f00; z-index: 2; }
      main::after { content: ""; display: block; width: 24px; height: 24px; background: #000; animation: slide 1s infinite alternate; }
      @keyframes slide { to { transform: translateX(300px); } }
      main[data-presenting] { background: #00f; }
    </style>
    <main><div data-participant-id="host" data-tile-media-id="host"></div></main>
    <aside hidden>People</aside>
  ` }));
  await page.goto(url);
  await page.bringToFront();
  await page.evaluate(() => {
    const getDisplayMedia = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getDisplayMedia = async options => {
      const stream = await getDisplayMedia(options);
      document.body.dataset.audioTrack = stream.getAudioTracks()[0]?.id;
      return stream;
    };
  });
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
  const openPanel = () => video.evaluate(async video => {
    const main = document.querySelector('main')!;
    const panel = document.querySelector('aside')!;
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 36;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    panel.hidden = false;
    main.setAttribute('data-presenting', '');
    const slide = panel.animate([{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }], 650);
    void slide.finished.then(() => main.setAttribute('style', 'margin-right: 240px'));

    const end = performance.now() + 900;
    let overlapping = false;
    let panelRecorded = false;
    while (performance.now() < end) {
      await new Promise(requestAnimationFrame);
      overlapping ||= panel.getBoundingClientRect().left < main.getBoundingClientRect().right;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      panelRecorded ||= pixels.some((value, i) => i % 4 === 0 && value > 130 && pixels[i + 1] < 55 && pixels[i + 2] < 55);
    }
    return { overlapping, panelRecorded };
  });
  const expectPanelExcluded = async () => {
    const transition = await openPanel();
    assert.equal(transition.overlapping, true, 'the panel must cover some of the stage during the fixture animation');
    assert.equal(transition.panelRecorded, false, 'the sliding panel must never appear in captured frames');
  };
  await expectPanelExcluded();
  assert.ok(await capture.evaluate(result => {
    const audio = result?.stream.getAudioTracks()[0];
    return audio?.readyState === 'live' && audio.id === document.body.dataset.audioTrack;
  }));
  assert.deepEqual(await frame(2), size);
  assert.equal(await page.locator('main').evaluate(stage => getComputedStyle(stage).isolation), 'isolate');
  await page.locator('main').evaluate(stage => {
    const replacement = stage.cloneNode(true) as HTMLElement;
    replacement.removeAttribute('data-presenting');
    stage.replaceWith(replacement);
  });
  assert.deepEqual(await frame(1), size);
  await page.evaluate(() => {
    document.querySelector('aside')!.hidden = true;
    document.querySelector('main')!.style.marginRight = '';
  });
  await expectPanelExcluded();
  assert.deepEqual(await frame(2), size);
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

test('Meet capture records tab audio while element restriction is pending', { timeout: 5000 }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<main><div data-participant-id="host" data-tile-media-id="host">Stage</div></main>');
    const tone = await page.evaluateHandle(() => {
      const canvas = document.createElement('canvas');
      const audioContext = new AudioContext();
      const sink = audioContext.createMediaStreamDestination();
      const oscillator = audioContext.createOscillator();
      oscillator.connect(sink);
      oscillator.start();
      const [audio] = sink.stream.getAudioTracks();
      const [video] = canvas.captureStream().getVideoTracks();
      Object.assign(video, {
        restrictTo() {
          document.body.dataset.restricting = 'true';
          return new Promise<void>(() => undefined);
        }
      });
      const stream = new MediaStream([video, audio]);
      Object.defineProperty(navigator, 'mediaDevices', { value: { getDisplayMedia: async () => stream } });
      Object.assign(window, {
        RestrictionTarget: { fromElement: async (element: Element) => element },
        MediaStreamTrackProcessor: class {},
      });
      return { audioContext, oscillator };
    });
    const capture = await page.evaluateHandle(startMeetCapture);
    const pendingRecording = await capture.evaluate(async (result, { audioContext, oscillator }) => {
      if (!result) throw new Error('No capture stream');
      const original = await navigator.mediaDevices.getDisplayMedia();
      const audio = result.stream.getAudioTracks()[0];
      const active = audio === original.getAudioTracks()[0] && audio.readyState === 'live';
      const recorder = new MediaRecorder(result.stream, { mimeType: 'video/webm;codecs=vp9,opus' });
      let bytes = 0;
      recorder.ondataavailable = event => { bytes += event.data.size; };
      const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
      recorder.start();
      result.primeVideo?.();
      const toneEnded = new Promise<void>(resolve => oscillator.addEventListener('ended', () => resolve(), { once: true }));
      oscillator.stop(audioContext.currentTime + 0.35);
      await toneEnded;
      recorder.stop();
      await stopped;
      result.stop();
      return { restrictionPending: document.body.dataset.restricting === 'true', originalAudioActive: active, bytes };
    }, tone);
    assert.ok(pendingRecording.restrictionPending && pendingRecording.originalAudioActive);
    assert.ok(pendingRecording.bytes > 1000, 'MediaRecorder must write the tab audio before restriction resolves');
  } finally {
    await browser.close();
  }
});
