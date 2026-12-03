// This runs in the Meet page because Chrome only allows Region Capture on a
// video track that captures its own tab.
export async function startMeetCapture() {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    console.error('MediaDevices or getDisplayMedia not supported in this browser.');
    return;
  }

  const fullTab = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: {
      autoGainControl: false,
      channels: 2,
      channelCount: 2,
      echoCancellation: false,
      noiseSuppression: false,
    },
    preferCurrentTab: true,
  } as DisplayMediaStreamOptions);
  const stopFullTab = () => fullTab.getTracks().forEach(track => track.stop());
  const fallback = { stream: fullTab, stop: stopFullTab };
  const reportFallback = (reason: unknown) => console.warn('Meet stage capture unavailable; recording full tab', String(reason));

  const [track] = fullTab.getVideoTracks() as (MediaStreamTrack & { cropTo?(target: unknown): Promise<void> })[];
  const { CropTarget, MediaStreamTrackProcessor } = window as Window & {
    CropTarget?: { fromElement(element: Element): Promise<unknown> };
    MediaStreamTrackProcessor?: new (options: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> };
  };
  const findStage = () => [...document.querySelectorAll('main')]
    .find(element => element.querySelector('[data-participant-id][data-tile-media-id]') &&
      element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0);
  let stage = findStage();
  if (!stage || !CropTarget || !track?.cropTo || !MediaStreamTrackProcessor) {
    reportFallback(stage ? 'Chrome Region Capture unavailable' : 'meeting stage not found');
    return fallback;
  }

  const units = Math.max(1, Math.floor(Math.min(track.getSettings().width || innerWidth, 1920) / 32));
  const canvas = document.createElement('canvas');
  canvas.width = units * 32;
  canvas.height = units * 18;
  const painter = canvas.getContext('2d');
  if (!painter) {
    reportFallback('canvas unavailable');
    return fallback;
  }

  // Meet can replace its <main> during layout changes. Crop to one persistent
  // transparent element whose bounds track the live stage before Chrome paints.
  const region = document.createElement('div');
  region.style.cssText = 'position: fixed; pointer-events: none; opacity: 0.001; background: black';
  document.body.append(region);
  let missingStageTimer: number | undefined;
  let usingFullTab = false;
  const setRegion = (left: number, top: number, width: number, height: number) => {
    region.style.left = `${left}px`;
    region.style.top = `${top}px`;
    region.style.width = `${width}px`;
    region.style.height = `${height}px`;
  };
  const updateRegion = () => {
    const replacement = stage?.isConnected ? stage : findStage();
    if (stage !== replacement) {
      resize.disconnect();
      stage = replacement;
      if (stage) resize.observe(stage);
    }
    if (!stage) {
      if (!usingFullTab && missingStageTimer === undefined) {
        missingStageTimer = window.setTimeout(() => {
          missingStageTimer = undefined;
          usingFullTab = true;
          reportFallback('meeting stage removed');
          setRegion(0, 0, innerWidth, innerHeight);
        }, 2000);
      }
      return;
    }
    clearTimeout(missingStageTimer);
    missingStageTimer = undefined;
    usingFullTab = false;
    const { left, top, width, height } = stage.getBoundingClientRect();
    if (width > 0 && height > 0) setRegion(left, top, width, height);
  };
  const resize = new ResizeObserver(updateRegion);
  const mutation = new MutationObserver(records => {
    if (!stage?.isConnected || records.some(record => record.target === stage)) updateRegion();
  });
  const cleanupRegion = () => {
    clearTimeout(missingStageTimer);
    resize.disconnect();
    mutation.disconnect();
    window.removeEventListener('resize', updateRegion);
    region.remove();
  };
  updateRegion();
  resize.observe(stage);
  mutation.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class'] });
  window.addEventListener('resize', updateRegion);

  let reader: ReadableStreamDefaultReader<VideoFrame>;
  try {
    await track.cropTo(await CropTarget.fromElement(region));
    reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  } catch (error) {
    cleanupRegion();
    await track.cropTo(null).catch(() => undefined);
    reportFallback(error);
    return fallback;
  }

  // Chrome changes the source size as Meet resizes its stage. Keep one encoder
  // size for the entire recording and fit each frame without stretching it.
  const [videoTrack] = canvas.captureStream(0).getVideoTracks() as CanvasCaptureMediaStreamTrack[];
  let stopped = false;
  async function paintFrames(context: CanvasRenderingContext2D) {
    while (!stopped) {
      const { value: frame, done } = await reader.read();
      if (done) break;
      try {
        if (missingStageTimer !== undefined) continue;
        const scale = Math.min(canvas.width / frame.displayWidth, canvas.height / frame.displayHeight);
        const width = frame.displayWidth * scale;
        const height = frame.displayHeight * scale;
        context.fillStyle = '#000';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(frame, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
        videoTrack.requestFrame();
      } finally {
        frame.close();
      }
    }
  }
  void paintFrames(painter).catch(error => console.warn('Meet stage frame processing stopped', String(error)));

  console.info('Meet stage capture enabled', { width: canvas.width, height: canvas.height });

  return {
    stream: new MediaStream([videoTrack, ...fullTab.getAudioTracks()]),
    stop() {
      stopped = true;
      cleanupRegion();
      void reader.cancel().catch(() => undefined);
      videoTrack.stop();
      stopFullTab();
    },
  };
}
