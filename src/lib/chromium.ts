import { Browser, BrowserContext, Page, chromium as plainChromium } from 'playwright';
import { chromium } from 'playwright-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import { join } from 'node:path';
import config from '../config';
import { getCorrelationIdLog } from '../util/logger';

const stealthPlugin = StealthPlugin();
stealthPlugin.enabledEvasions.delete('iframe.contentWindow');
stealthPlugin.enabledEvasions.delete('media.codecs');
chromium.use(stealthPlugin);

export type BotType = 'microsoft' | 'google' | 'zoom';

const externalBrowserContexts = new WeakSet<BrowserContext>();
// Contexts this worker created in the sidecar for one meeting and must dispose of.
const meetingOnlyContexts = new WeakSet<BrowserContext>();

export function isExternalBrowserContext(context?: BrowserContext | null): boolean {
  return Boolean(context && externalBrowserContexts.has(context));
}

export async function closeBotBrowser(page?: Page): Promise<void> {
  if (!page) return;
  const context = page.context();
  const browser = context.browser();
  // Disconnecting CDP alone leaves the meeting running in the persistent tab.
  if (isExternalBrowserContext(context) && !page.isClosed()) await page.close();
  if (meetingOnlyContexts.has(context)) await context.close().catch(() => undefined);
  if (browser?.isConnected()) await browser.close();
  else if (!page.isClosed()) await context.close();
}

async function resizeBrowserWindow(page: Page, size: { width: number; height: number }, correlationId: string) {
  const log = getCorrelationIdLog(correlationId);

  try {
    const client = await page.context().newCDPSession(page);
    const { windowId } = await client.send('Browser.getWindowForTarget');
    await client.send('Browser.setWindowBounds', {
      windowId,
      bounds: {
        windowState: 'normal',
        left: 0,
        top: 0,
        width: size.width,
        height: size.height,
      },
    });
  } catch (err: any) {
    console.warn(`${log} Unable to resize Chrome window through CDP`, err?.message ?? err);
  }
}

function attachBrowserErrorHandlers(browser: Browser | null, context: BrowserContext, page: Page, correlationId: string) {
  const log = getCorrelationIdLog(correlationId);

  browser?.on('disconnected', () => {
    console.log(`${log} Browser has disconnected!`);
  });

  context.on('close', () => {
    console.log(`${log} Browser has closed!`);
  });

  page.on('crash', (page) => {
    console.error(`${log} Page has crashed! ${page?.url()}`);
  });

  page.on('close', (page) => {
    console.log(`${log} Page has closed! ${page?.url()}`);
  });
}

async function launchBrowserWithTimeout(launchFn: () => Promise<Browser>, timeoutMs: number, correlationId: string): Promise<Browser> {
  let timeoutId: NodeJS.Timeout;
  let finished = false;

  return new Promise((resolve, reject) => {
    // Set up timeout
    timeoutId = setTimeout(() => {
      if (!finished) {
        finished = true;
        reject(new Error(`Browser launch timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    // Start launch
    launchFn()
      .then(result => {
        if (!finished) {
          finished = true;
          clearTimeout(timeoutId);
          console.log(`${getCorrelationIdLog(correlationId)} Browser launch function success!`);
          resolve(result);
        }
      })
      .catch(err => {
        console.error(`${getCorrelationIdLog(correlationId)} Error launching browser`, err);
        if (!finished) {
          finished = true;
          clearTimeout(timeoutId);
          reject(err);
        }
      });
  });
}

async function launchPersistentContextWithTimeout(launchFn: () => Promise<BrowserContext>, timeoutMs: number, correlationId: string): Promise<BrowserContext> {
  let timeoutId: NodeJS.Timeout;
  let finished = false;

  return new Promise((resolve, reject) => {
    timeoutId = setTimeout(() => {
      if (!finished) {
        finished = true;
        reject(new Error(`Persistent browser launch timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    launchFn()
      .then(result => {
        if (!finished) {
          finished = true;
          clearTimeout(timeoutId);
          console.log(`${getCorrelationIdLog(correlationId)} Persistent browser launch function success!`);
          resolve(result);
        }
      })
      .catch(err => {
        console.error(`${getCorrelationIdLog(correlationId)} Error launching persistent browser`, err);
        if (!finished) {
          finished = true;
          clearTimeout(timeoutId);
          reject(err);
        }
      });
  });
}

async function createBrowserContext(url: string, correlationId: string, botType: BotType = 'google'): Promise<Page> {
  const size = { width: 1280, height: 720 };
  const browserWindowSize = { width: size.width, height: size.height + 80 };

  // Use the same minimal Chrome launch for every provider. Tab capture and
  // Teams' ffmpeg recorder do not need disabled web security or forced WebGL.
  const firstRunSuppressionArgs: string[] = [
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-first-run-ui',
    '--disable-default-browser-promo',
    '--disable-default-apps',
  ];

  const browserArgs: string[] = [
    ...firstRunSuppressionArgs,
    '--no-sandbox',
    '--disable-setuid-sandbox',
    `--window-size=${browserWindowSize.width},${browserWindowSize.height}`,
    '--auto-accept-this-tab-capture',
    '--autoplay-policy=no-user-gesture-required',
  ];

  // Fake device args - only for Microsoft Teams
  // Teams needs fake devices to interact with pre-join screen toggles,
  // but actual recording is done via ffmpeg (X11 + PulseAudio)
  const fakeDeviceArgs: string[] = [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
  ];

  // Google Meet and Zoom use browser-based recording (getDisplayMedia + MediaRecorder)
  // and don't need fake devices:
  // - Google Meet: clicks "Continue without microphone and camera"
  // - Zoom: expects "Cannot detect your camera/microphone" notifications
  if (botType === 'microsoft') browserArgs.push(...fakeDeviceArgs);
  const ignoreDefaultArgs = ['--mute-audio', '--enable-automation'];

  // Teams-specific display args: kiosk mode prevents address bar from showing in ffmpeg recording
  // Google Meet and Zoom don't need this since they use tab capture (getDisplayMedia)
  const displayArgs = botType === 'microsoft'
    ? ['--kiosk', '--start-maximized']
    : [];

  console.log(`${getCorrelationIdLog(correlationId)} Launching browser for ${botType} bot (fake devices: ${botType === 'microsoft'})`);

  const contextOptions = {
    ...(botType !== 'google' ? {
      permissions: ['camera', 'microphone'],
    } : {}),
    viewport: size,
    ignoreHTTPSErrors: true,
    // Record video only in development for debugging. Keep Google Meet's
    // anonymous admission context close to a regular incognito tab.
    ...(process.env.NODE_ENV === 'development' && botType !== 'google' && {
      recordVideo: {
        dir: './debug-videos/',
        size: size,
      },
    }),
  };

  // Teams captures the worker's X11 display and PulseAudio, so its browser
  // must stay local. Google Meet and Zoom capture their own Chrome tab.
  const cdpUrl = botType === 'microsoft' ? undefined :
    config.chromeCdpUrl || (botType === 'google' ? config.googleChromeCdpUrl : undefined);
  const userDataDir = botType === 'google' && config.googleChromeUserDataDir
    ? config.googleChromeUserDataDir
    : config.chromeUserDataDir && join(config.chromeUserDataDir, botType);

  if (cdpUrl && botType === 'google') {
    // The sidecar is stock Linux Chrome set up like m5's (see Dockerfile.chrome-cdp). Use
    // it as a person would: an incognito window at the window's own size, without page
    // plugins or viewport and media emulation, which pages can tell apart from a regular
    // Chrome. Playwright otherwise forces a light color scheme on every page.
    console.log(`${getCorrelationIdLog(correlationId)} Opening an incognito window in external Chrome`, { cdpUrl });
    const browser = await launchBrowserWithTimeout(
      async () => await plainChromium.connectOverCDP(cdpUrl),
      60000,
      correlationId
    );
    const context = await browser.newContext({
      viewport: null,
      colorScheme: null,
      reducedMotion: null,
      forcedColors: null,
      ...(config.googleChromeStorageStatePath ? { storageState: config.googleChromeStorageStatePath } : {}),
    });
    externalBrowserContexts.add(context);
    meetingOnlyContexts.add(context);
    const page = await context.newPage();
    attachBrowserErrorHandlers(browser, context, page, correlationId);
    return page;
  }

  if (cdpUrl) {
    console.log(`${getCorrelationIdLog(correlationId)} Connecting ${botType} bot to external Chrome`, {
      cdpUrl,
    });

    const browser = await launchBrowserWithTimeout(
      async () => await chromium.connectOverCDP(cdpUrl),
      60000,
      correlationId
    );

    const profileContext = browser.contexts()[0];
    const context = profileContext ?? await browser.newContext(contextOptions);
    externalBrowserContexts.add(context);
    // playwright-extra binds page plugins only for new contexts. Bind the existing
    // CDP context too, preserving its cookies and storage across meeting jobs.
    if (context === profileContext) await chromium['_bindBrowserContextEvents'](context);
    if (botType !== 'google') {
      await context.grantPermissions(['microphone', 'camera'], { origin: url });
    }

    const page = await context.newPage();
    await resizeBrowserWindow(page, browserWindowSize, correlationId);
    await page.setViewportSize(size);
    attachBrowserErrorHandlers(browser, context, page, correlationId);

    console.log(`${getCorrelationIdLog(correlationId)} External Chrome connected successfully!`);

    return page;
  }

  if (userDataDir) {
    console.log(`${getCorrelationIdLog(correlationId)} Launching ${botType} bot with persistent Chrome profile`, {
      userDataDir,
    });

    const context = await launchPersistentContextWithTimeout(
      async () => await chromium.launchPersistentContext(userDataDir, {
        ...contextOptions,
        headless: false,
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
        args: [
          ...browserArgs,
          ...displayArgs,
        ],
        ignoreDefaultArgs,
        executablePath: config.chromeExecutablePath,
      }),
      60000,
      correlationId
    );

    const page = context.pages()[0] ?? await context.newPage();
    if (botType !== 'microsoft') await resizeBrowserWindow(page, browserWindowSize, correlationId);
    await page.setViewportSize(size);
    attachBrowserErrorHandlers(context.browser(), context, page, correlationId);

    console.log(`${getCorrelationIdLog(correlationId)} Persistent browser launched successfully!`);

    return page;
  }

  const browser = await launchBrowserWithTimeout(
    async () => await chromium.launch({
      headless: false,
      // Don't let Playwright install its own SIGTERM/SIGINT/SIGHUP handlers — they
      // close the browser immediately when the node process receives a signal, which
      // breaks our graceful shutdown (we want the in-flight recording to finish).
      // The app explicitly calls browser.close() when the recording is done.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      args: [
        ...browserArgs,
        ...displayArgs,
      ],
      ignoreDefaultArgs,
      executablePath: config.chromeExecutablePath,
    }),
    60000,
    correlationId
  );

  const context = await browser.newContext({
    ...contextOptions,
    ...(config.googleChromeStorageStatePath && botType === 'google' ? {
      storageState: config.googleChromeStorageStatePath,
    } : {}),
  });

  // Grant permissions so Teams will play audio (Teams requires this unlike Google Meet)
  if (botType !== 'google') {
    await context.grantPermissions(['microphone', 'camera'], { origin: url });
  }

  const page = await context.newPage();

  // Attach common error handlers
  attachBrowserErrorHandlers(browser, context, page, correlationId);

  console.log(`${getCorrelationIdLog(correlationId)} Browser launched successfully!`);

  return page;
}

export default createBrowserContext;
