import { configureBotCameraControls, installBotCamera } from '../lib/botCamera';
import { Frame, Page } from 'playwright';
import { JoinParams, AbstractMeetBot } from './AbstractMeetBot';
import { BotStatus, WaitPromise } from '../types';
import config from '../config';
import { RecordingUploadFailedError, UnsupportedMeetingError, WaitingAtLobbyRetryError } from '../error';
import { v4 } from 'uuid';
import { patchBotStatus } from '../services/botService';
import { RecordingTask } from '../tasks/RecordingTask';
import { ContextBridgeTask } from '../tasks/ContextBridgeTask';
import { getWaitingPromise } from '../lib/promise';
import { trackParticipants, saveParticipantTimeline } from './participantTimeline';
import { openZoomParticipantReader } from './zoomParticipants';
import createBrowserContext, { closeBotBrowser } from '../lib/chromium';
import { Logger } from 'winston';
import { handleUnsupportedMeetingError, handleWaitingAtLobbyError } from './MeetBotBase';
import { ZOOM_REQUEST_DENIED } from '../constants';
import { installZoomNoticeDismissal } from '../lib/zoomNotifications';
import { logKeyboardFailure, namedButton, observePointerInput, pressControl, typeControl, visibleControl } from '../lib/meetingKeyboard';

abstract class BotBase extends AbstractMeetBot {
  protected page: Page;
  protected slightlySecretId: symbol; // Use any hard-to-guess identifier
  protected _logger: Logger;
  protected _correlationId: string;
  constructor(logger: Logger, correlationId: string) {
    super();
    this.slightlySecretId = Symbol(v4());
    this._logger = logger;
    this._correlationId = correlationId;
  }
}

export class ZoomBot extends BotBase {
  constructor(logger: Logger, correlationId: string) {
    super(logger, correlationId);
  }

  // TODO use base class for shared functions such as bot status and bot logging
  // TODO Lift the JoinParams to the constructor argument
  async join({ url, name, bearerToken, teamId, timezone, userId, eventId, botId, thumbnailId, passcode, uploader }: JoinParams): Promise<void> {
    const _state: BotStatus[] = ['processing'];

    const handleUpload = async () => {
      this._logger.info('Begin recording upload to server', { userId, teamId });
      const uploadResult = await uploader.uploadRecordingToRemoteStorage();
      this._logger.info('Recording upload result', { uploadResult, userId, teamId });
      return uploadResult;
    };
    
    try {
      const pushState = (st: BotStatus) => _state.push(st);
      await this.joinMeeting({ url, name, bearerToken, teamId, timezone, userId, eventId, botId, thumbnailId, passcode, pushState, uploader });
      await patchBotStatus({ botId, eventId, provider: 'zoom', status: _state, token: bearerToken }, this._logger);

      // Finish the upload from the temp video
      const uploadResult = await handleUpload();

      if (_state.includes('finished') && !uploadResult) {
        _state.splice(_state.indexOf('finished'), 1, 'failed');
        throw new RecordingUploadFailedError('Zoom recording completed but upload failed');
      }
    } catch(error) {
      if (!_state.includes('finished') && !_state.includes('failed'))
        _state.push('failed');

      await patchBotStatus({ botId, eventId, provider: 'zoom', status: _state, token: bearerToken }, this._logger);
      
      if (error instanceof WaitingAtLobbyRetryError) {
        await handleWaitingAtLobbyError({ token: bearerToken, botId, eventId, provider: 'zoom', error }, this._logger);
      }

      if (error instanceof UnsupportedMeetingError) {
        await handleUnsupportedMeetingError({ token: bearerToken, botId, eventId, provider: 'zoom', error }, this._logger);
      }

      throw error;
    } finally {
      // Close the meeting tab before disconnecting from persistent Chrome.
      try {
        await closeBotBrowser(this.page);
      } catch (cleanupErr) {
        this._logger.warn('Browser cleanup in join finally failed (non-fatal)', { error: cleanupErr });
      }
    }
  }

  private async joinMeeting({ pushState, ...params }: JoinParams & { pushState(state: BotStatus): void }): Promise<void> {
    const { url, name } = params;
    const displayName = name || 'ScreenApp Notetaker';
    this._logger.info('Launching browser for Zoom...', { userId: params.userId });

    this.page = await createBrowserContext(url, this._correlationId, 'zoom');
    await installBotCamera(this.page, { thumbnailId: params.thumbnailId, bearerToken: params.bearerToken, authBaseUrlV2: config.authBaseUrlV2 });

    const pointerEvents = await observePointerInput(this.page);
    await this.prepareZoomClientPermissions();
    await this.page.route('**/*.exe', route => route.abort());
    let client: Page | Frame = this.page;
    let stopDismissingNotices: (() => Promise<void>) | undefined;
    try {
      await this.page.goto(url, { waitUntil: 'domcontentloaded' });
      client = await this.openWebClient(url);
      await this.submitPrejoin(client, displayName, params.passcode, !!params.thumbnailId);
      await this.waitForAdmission(client);
      await this.muteMicrophone(client);
      if (params.thumbnailId) await configureBotCameraControls(client, 'zoom', this._logger, pressControl);
    } catch (error) {
      await logKeyboardFailure(this.page, client, 'zoom-keyboard-join', error, this._logger, params.userId, params.botId);
      throw error;
    } finally {
      this._logger.info('Zoom admission input', { pointerEvents: pointerEvents() });
    }

    try {
      stopDismissingNotices = await installZoomNoticeDismissal(client);
    } catch (error) {
      this._logger.warn('Unable to install Zoom advisory notification cleanup', { error });
    }

    pushState('joined');
    this._logger.info('Begin recording...');
    try {
      await this.recordMeetingPage(params, client, displayName);
    } finally {
      await stopDismissingNotices?.();
    }

    pushState('finished');
  }

  private async prepareZoomClientPermissions(): Promise<void> {
    const page = this.page;
    const isZoom = ({ protocol, hostname }: URL) =>
      protocol === 'https:' && (hostname === 'zoom.us' || hostname.endsWith('.zoom.us'));
    const grants = new Map<string, Promise<void>>();
    await page.route(isZoom, async route => {
      const request = route.request();
      const type = request.resourceType();
      if (type === 'document' || type === 'script') {
        // The launcher can redirect to app.zoom.us while loading scripts from a separate Zoom host.
        // Apply the existing media permission policy to the document's origin before its app starts.
        const documentUrl = new URL(type === 'document' ? request.url() : request.frame().url());
        if (isZoom(documentUrl)) {
          const { origin } = documentUrl;
          let grant = grants.get(origin);
          if (!grant) {
            grant = page.context().grantPermissions(['microphone', 'camera'], { origin });
            grants.set(origin, grant);
          }
          await grant;
        }
      }
      await route.fallback();
    });
  }

  private async checkJoinWall(root: Page | Frame): Promise<void> {
    // Zoom embeds the reCAPTCHA disclosure badge on its ordinary prejoin form.
    const captcha = visibleControl(root, root.locator('iframe[title*="captcha" i]:not(.grecaptcha-badge *), input[name="captcha"]')
      .or(root.getByText(/verify (?:that )?you are (?:a )?human|complete the captcha|로봇이 아닙니다|사람인지 확인/i)));
    if (await captcha.isVisible()) throw new UnsupportedMeetingError('Zoom requires CAPTCHA verification', null);
    const signIn = visibleControl(root, root.getByText(/sign in to join|sign in with an authorized account|only authenticated users can join|로그인해야 (?:참가|참여)|로그인하여 (?:참가|참여)|인증된 사용자만/i));
    if (/\/(?:signin|sign-in|login)(?:[/?#]|$)/i.test(new URL(root.url()).pathname) || await signIn.isVisible()) {
      throw new UnsupportedMeetingError('Zoom requires sign-in to join', null);
    }
  }

  private zoomName(root: Page | Frame) {
    return visibleControl(root, root.locator('#input-for-name')
      .or(root.getByRole('textbox', { name: /^(?:Your Name|Display Name|Name|이름|표시 이름)$/i })));
  }

  private zoomJoin(root: Page | Frame) {
    return namedButton(root, /^(?:Join(?: Meeting)?|참가(?:하기)?|참여(?:하기)?)$/i);
  }

  private async openWebClient(url: string): Promise<Page | Frame> {
    const page = this.page;
    const browserLabel = /^(?:Join from (?:your )?browser|브라우저에서 (?:참가|참여)(?:하기)?|브라우저로 (?:참가|참여))$/i;
    const browserJoin = visibleControl(page, namedButton(page, browserLabel)
      .or(page.getByRole('link', { name: browserLabel })));
    const cookies = namedButton(page, /^(?:Accept (?:All )?Cookies|쿠키 (?:허용|수락)|모든 쿠키 (?:허용|수락))$/i);
    const download = namedButton(page, /^(?:Download Now|지금 다운로드)$/i);
    const launcher = namedButton(page, /^(?:Launch Meeting|회의 시작|회의 실행)$/i);
    let deadline = Date.now() + 3 * 4000;
    let browserActivated = false;
    let downloadActivated = false;
    let cookiesAccepted = false;
    let launcherSeen = false;
    let triedDirect = false;
    while (Date.now() < deadline) {
      await this.checkJoinWall(page);
      if (!cookiesAccepted && await cookies.isVisible()) {
        await pressControl(cookies);
        cookiesAccepted = true;
        continue;
      }
      const frame = page.frames().find(candidate => candidate !== page.mainFrame() && candidate.name() === 'webclient');
      if (frame) return frame;
      if (await this.zoomName(page).isVisible() || await this.zoomJoin(page).isVisible() ||
          await page.locator('#wc-footer:visible').isVisible()) return page;

      if (!browserActivated && await browserJoin.isVisible()) {
        await pressControl(browserJoin);
        browserActivated = true;
        deadline = Date.now() + 10_000;
      } else if (!downloadActivated && await download.isVisible()) {
        await pressControl(download);
        downloadActivated = true;
      }
      launcherSeen ||= browserActivated || downloadActivated || await launcher.isVisible();
      if (Date.now() + 250 >= deadline && launcherSeen && !triedDirect) {
        // Some launchers offer only the desktop app. Preserve the browser-client fallback.
        const webUrl = new URL(url);
        if (webUrl.pathname.startsWith('/j/')) {
          triedDirect = true;
          webUrl.pathname = webUrl.pathname.replace('/j/', '/wc/join/');
          await page.goto(webUrl.href, { waitUntil: 'domcontentloaded' });
          deadline = Date.now() + 30_000;
        }
      }
      await page.waitForTimeout(250);
    }
    throw new Error('Zoom did not display a recognized launcher or web client');
  }

  private async submitPrejoin(root: Page | Frame, name: string, passcode: string | undefined, thumbnail: boolean): Promise<void> {
    const dismissLabel = /^(?:Continue without microphone and camera|마이크와 카메라 없이 계속(?:하기)?)$/i;
    const dismiss = visibleControl(root, namedButton(root, dismissLabel).or(root.getByRole('link', { name: dismissLabel })));
    const passcodeInput = visibleControl(root, root.locator('#input-for-pwd')
      .or(root.getByRole('textbox', { name: /^(?:Meeting Passcode|Passcode|회의 암호|암호)$/i })));
    const namedInput = this.zoomName(root);
    const unnamedInput = visibleControl(root, root.getByRole('textbox', { name: '', exact: true })
      .and(root.locator('input[type="text"]:not(#input-for-pwd):not([readonly])')));
    const join = this.zoomJoin(root);
    const deadline = Date.now() + 60_000;
    let cameraConfigured = false;
    const checkWall = () => this.checkJoinWall(root);
    while (Date.now() < deadline) {
      await checkWall();
      if (await dismiss.isVisible()) {
        const prompt = visibleControl(root, root.getByText(/Do you want people to (?:see|hear) you in the meeting\?|회의에서.*(?:보이|들리)/i));
        const closing = await (await prompt.isVisible() ? prompt : dismiss).elementHandle({ timeout: 1000 });
        if (!closing) continue;
        try {
          await pressControl(dismiss, checkWall);
          await closing.waitForElementState('hidden', { timeout: 5000 });
        } finally {
          await closing.dispose();
        }
        continue;
      }
      if (await root.locator('#wc-footer:visible').isVisible()) return;
      if (await passcodeInput.isVisible()) {
        if (!passcode) throw new UnsupportedMeetingError('Zoom meeting requires a passcode, but none was provided', null);
        if (await passcodeInput.inputValue() !== passcode) {
          await typeControl(passcodeInput, passcode, checkWall);
          continue;
        }
      }
      const nameInput = await namedInput.isVisible() ? namedInput : unnamedInput;
      if (await nameInput.isVisible() && await nameInput.inputValue() !== name) {
        await typeControl(nameInput, name, checkWall);
        continue;
      }
      if (await join.isVisible() && await join.isEnabled() && await nameInput.isVisible()) {
        if (thumbnail && !cameraConfigured) {
          await configureBotCameraControls(root, 'zoom', this._logger, pressControl);
          cameraConfigured = true;
          continue;
        }
        await pressControl(join, checkWall);
        return;
      }
      await this.page.waitForTimeout(250);
    }
    throw new Error('Zoom did not display a usable prejoin form');
  }

  private async waitForAdmission(client: Page | Frame): Promise<void> {
    const lobby = visibleControl(client, client.getByText(/^waiting room$|wait(?:ing)? (?:in the waiting room|for the host)|host will let you in|^대기실$|호스트가.*(?:참가|입장)/i));
    const audio = namedButton(client, /^(?:Join (?:Audio )?(?:by|with) Computer(?: Audio)?|Computer Audio로 참가|컴퓨터 오디오로 참가|컴퓨터 오디오로 참여)$/i);
    const leave = namedButton(client, /^(?:Leave(?: Meeting)?|나가기|회의 나가기)$/i);
    const footer = client.locator('#wc-footer:visible').first();
    const start = Date.now();
    let lobbySeen = false;
    let audioActivated = false;
    while (Date.now() - start < config.joinWaitTime * 60 * 1000) {
      await this.checkJoinWall(client);
      if (await client.getByText(ZOOM_REQUEST_DENIED).first().isVisible()) break;
      if (await lobby.isVisible()) {
        if (!lobbySeen) this._logger.info('Zoom is waiting for admission');
        lobbySeen = true;
      } else {
        if (!audioActivated && await audio.isVisible()) {
          await pressControl(audio);
          audioActivated = true;
        }
        if (await leave.isVisible() || (await footer.isVisible() &&
            /(?:[1-9]\d*)\s*(?:participants\b|참가자|명)|참가자\s*[1-9]\d*/i.test(await footer.innerText({ timeout: 1000 })))) {
          this._logger.info('Bot is entering the Zoom meeting after the waiting room');
          return;
        }
      }
      await this.page.waitForTimeout(2000);
    }
    const bodyText = await client.locator('body').innerText({ timeout: 1000 }).catch(() => '');
    if (!lobbySeen && !bodyText.includes(ZOOM_REQUEST_DENIED)) throw new Error('Zoom did not display an admission screen');
    throw new WaitingAtLobbyRetryError('Zoom bot could not enter the meeting...', bodyText, false, 0);
  }

  private async muteMicrophone(client: Page | Frame): Promise<void> {
    const muteName = /^(?:Mute(?: my (?:microphone|audio))?|(?:내 )?마이크 음소거(?:하기)?)$/i;
    const unmuteName = /^(?:Unmute(?: my (?:microphone|audio))?|(?:내 )?마이크 음소거 해제(?:하기)?)$/i;
    const footer = client.locator('#wc-footer');
    const mute = footer.getByRole('button', { name: muteName });
    const audio = footer.getByRole('button', { name: /^(Audio|오디오)$/i });
    const noDeviceUnmuted = audio.filter({ has: client.locator('svg.SvgAudioMuteDisallowed, svg.SvgAudioMuteDisallowedHovered') });
    const noDeviceMuted = audio.filter({ has: client.locator('svg.SvgAudioUnmuteDisallowed, svg.SvgAudioUnmuteDisallowedHovered') });
    const muted = visibleControl(client, footer.getByRole('button', { name: unmuteName }).or(noDeviceMuted));
    const microphone = visibleControl(client, mute.or(noDeviceUnmuted).or(muted));
    const connecting = footer.getByRole('button', { name: /^(Audio|Join Audio|오디오|오디오 연결)$/i }).first();

    // Leave can appear before Zoom adds the microphone controls to the meeting footer.
    if (!(await microphone.isVisible())) {
      if (!(await client.locator('footer#wc-footer').isVisible()) && !(await connecting.isVisible())) return;
      await microphone.waitFor({ timeout: 5000 });
    }
    if (await muted.isVisible()) return;
    if (await mute.isVisible()) {
      await pressControl(mute);
    } else if (await noDeviceUnmuted.isVisible()) {
      // With no capture device, the audio button retries the microphone. The guest's
      // Mute button in Participants changes the meeting mute state directly.
      const openParticipants = footer.getByRole('button', { name: /^(?:Open the participants list pane|참가자 목록 열기)/i });
      const closeParticipants = footer.getByRole('button', { name: /^(?:Close the participants list pane|참가자 목록 닫기)/i });
      const opened = await openParticipants.isVisible();
      if (opened) await pressControl(openParticipants);

      const muteInPanel = client.locator('.participants-section-container__participants-footer-bottom')
        .getByRole('button', { name: muteName });
      await muteInPanel.waitFor({ timeout: 5000 });
      await pressControl(muteInPanel);
      await muted.waitFor({ timeout: 5000 });
      if (opened) await pressControl(closeParticipants);
    } else {
      return;
    }
    await muted.waitFor({ timeout: 5000 });
    this._logger.info('Zoom microphone muted by keyboard');
  }

  private async recordMeetingPage(params: JoinParams, client: Page | Frame, displayName: string): Promise<void> {
    const { teamId, userId, eventId, botId, uploader } = params;
    const duration = config.maxRecordingDuration * 60 * 1000;

    this._logger.info('Setting up the duration');
    const processingTime = 0.2 * 60 * 1000;
    const waitingPromise: WaitPromise = getWaitingPromise(processingTime + duration);

    this._logger.info('Setting up the recording connect functions');
    const chores = new ContextBridgeTask(
      this.page, 
      { ...params, botId: params.botId ?? '' },
      this.slightlySecretId.toString(),
      waitingPromise,
      uploader,
      this._logger
    );
    await chores.runAsync(null);

    this._logger.info('Setting up the recording Main Task');
    // Inject the MediaRecorder code into the browser context using page.evaluate
    const recordingTask = new RecordingTask(
      userId,
      teamId,
      this.page,
      duration,
      this.slightlySecretId.toString(),
      this._logger,
      Boolean(uploader.setParticipantTimeline)
    );
    const captureStartedAt = await recordingTask.runAsync(null);
    const finishTimeline = captureStartedAt !== undefined && uploader.setParticipantTimeline
      ? trackParticipants(this.page, displayName, captureStartedAt, this._logger, 'Zoom',
        () => openZoomParticipantReader(client, () => recordingTask.hasTabAudio()), { requireSpeech: true })
      : undefined;
  
    this._logger.info('Waiting for recording duration:', config.maxRecordingDuration, 'minutes...');
    waitingPromise.promise.then(async () => {
      this._logger.info('Closing the browser...');
      await closeBotBrowser(this.page);

      this._logger.info('Recording stopped; finalizing upload next...', { botId, eventId, userId, teamId });
    });
    await waitingPromise.promise;
    if (finishTimeline && captureStartedAt !== undefined) {
      const elapsed = chores.recordingEndedAt === undefined ? undefined : (chores.recordingEndedAt - captureStartedAt) / 1000;
      saveParticipantTimeline(uploader, finishTimeline(elapsed), this._logger, 'Zoom');
    }
  }
}
