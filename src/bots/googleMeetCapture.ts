interface MeetCapture {
  stream: MediaStream;
  stop(): void;
  primeVideo?(): void;
}

// Chrome Element Capture requires the page to capture its own tab.
export async function startMeetCapture(): Promise<MeetCapture | undefined> {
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
  const [track] = fullTab.getVideoTracks() as (MediaStreamTrack & { restrictTo?(target: unknown): Promise<void> })[];
  const { RestrictionTarget, MediaStreamTrackProcessor } = window as Window & {
    RestrictionTarget?: { fromElement(element: Element): Promise<unknown> };
    MediaStreamTrackProcessor?: new (options: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> };
  };
  const findStage = () => [...document.querySelectorAll('main')]
    .find(element => element.querySelector('[data-participant-id][data-tile-media-id]') &&
      element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0);
  const initialStage = findStage();
  if (!initialStage) {
    console.warn('Meet stage not found at startup; recording full tab');
    return { stream: fullTab, stop: stopFullTab };
  }

  const units = Math.max(1, Math.floor(Math.min(track?.getSettings().width || innerWidth, 1920) / 32));
  const canvas = document.createElement('canvas');
  canvas.width = units * 32;
  canvas.height = units * 18;
  const painter = canvas.getContext('2d');

  // Chrome changes the source size as Meet resizes its stage. Keep one encoder
  // size for the entire recording and fit each frame without stretching it.
  const [videoTrack] = canvas.captureStream(0).getVideoTracks() as CanvasCaptureMediaStreamTrack[];
  let stopped = false;
  let reader: ReadableStreamDefaultReader<VideoFrame> | undefined;
  let stage: HTMLElement | undefined;
  let restoreStage: (() => void) | undefined;
  let restricting = false;
  const reportHeldVideo = (reason: unknown) => console.warn('Meet stage video held; continuing tab audio', String(reason));

  async function paintFrames(context: CanvasRenderingContext2D, source: ReadableStreamDefaultReader<VideoFrame>) {
    while (!stopped) {
      const { value: frame, done } = await source.read();
      if (done) break;
      try {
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

  async function restrictStage(replacement: HTMLElement) {
    stage = replacement;
    if (!track?.restrictTo || !RestrictionTarget || !MediaStreamTrackProcessor || !painter) {
      reportHeldVideo('Chrome Element Capture unavailable');
      return;
    }
    restricting = true;
    restoreStage?.();
    const previousIsolation = replacement.style.isolation;
    // Chrome needs a separate stacking context to capture only this subtree.
    replacement.style.isolation = 'isolate';
    observer.disconnect();
    observer.observe(document.body, { childList: true, subtree: true });
    observer.observe(replacement, { attributes: true, attributeFilter: ['style'] });
    restoreStage = () => { replacement.style.isolation = previousIsolation; };
    try {
      await track.restrictTo(await RestrictionTarget.fromElement(replacement));
      if (!stopped && !reader) {
        reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
        void paintFrames(painter, reader).catch(reportHeldVideo);
        console.info('Meet stage capture enabled', { width: canvas.width, height: canvas.height });
      }
    } catch (error) {
      if (!stopped) reportHeldVideo(error);
    } finally {
      restricting = false;
      refreshStage();
    }
  }

  function refreshStage() {
    if (stopped) return;
    if (stage?.isConnected) {
      if (stage.style.isolation !== 'isolate') stage.style.isolation = 'isolate';
      return;
    }
    if (restricting) return;
    const replacement = findStage();
    if (replacement) void restrictStage(replacement);
  }

  // Keep sending the same video track and tab audio across stage remounts.
  // Before restriction succeeds the canvas is blank. A disconnected target
  // emits no new frames, so the last restricted frame stays visible.
  const observer = new MutationObserver(refreshStage);
  void restrictStage(initialStage);

  return {
    stream: new MediaStream([videoTrack, ...fullTab.getAudioTracks()]),
    primeVideo() {
      // MediaRecorder needs a video frame before it will write any audio.
      // Fill behind any stage pixels that arrived before the recorder started.
      if (painter) {
        painter.save();
        painter.globalCompositeOperation = 'destination-over';
        painter.fillStyle = '#000';
        painter.fillRect(0, 0, canvas.width, canvas.height);
        painter.restore();
      }
      videoTrack.requestFrame();
    },
    stop() {
      stopped = true;
      observer.disconnect();
      restoreStage?.();
      void reader?.cancel().catch(() => undefined);
      videoTrack.stop();
      stopFullTab();
    },
  };
}
