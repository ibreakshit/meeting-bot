import type { Frame, Locator, Page } from 'playwright';
import type { Logger } from 'winston';
import { uploadDebugImage } from '../services/bugService';

export async function describeKeyboardFocus(page: Page) {
  const frame = await findFocusedFrame(page);
  const focused = await frame.locator(':focus').elementHandle({ timeout: 300 }).catch(() => null);
  if (!focused) return null;
  try {
    const snapshot = await page.accessibility.snapshot({ root: focused, interestingOnly: false });
    return snapshot && { role: snapshot.role, name: snapshot.name.slice(0, 120) };
  } finally {
    await focused.dispose();
  }
}

export async function focusControl(target: Locator, checkScreen: () => Promise<void> = async () => undefined,
  toolbar?: Locator): Promise<void> {
  const page = target.page();
  let arrows = 0;
  for (let steps = 0; steps <= 30; steps++) {
    // Playwright resolves the role and accessible name, then compare with the actual focus.
    await checkScreen();
    if (await target.evaluateAll(elements => elements.some(element => element === document.activeElement)) && await target.isEnabled()) return;
    if (steps === 30 || !(await target.isVisible())) break;
    if (toolbar && await toolbar.locator(':focus').count()) {
      // Tab enters a toolbar with one tab stop. Its own ArrowRight handler moves focus within it.
      if (arrows++ === 5) break;
      await page.keyboard.press('ArrowRight');
    } else {
      await page.keyboard.press('Tab');
    }
  }
  const focused = await describeKeyboardFocus(page).catch(() => null);
  throw new Error(`Could not reach an enabled control by keyboard. Focus: ${JSON.stringify(focused)}`);
}

export async function pressControl(target: Locator, checkScreen: () => Promise<void> = async () => undefined,
  key?: 'Enter' | 'Space', toolbar?: Locator): Promise<void> {
  key ??= await target.evaluate(element =>
    element.matches('input[type=checkbox], input[type=radio], [role=switch], [role=checkbox]'), undefined,
  { timeout: 500 }) ? 'Space' : 'Enter';
  await focusControl(target, checkScreen, toolbar);
  await target.page().keyboard.press(key);
}

/**
 * Types into the focused control. Returns false when a new prompt moves focus part way,
 * so the caller can handle the prompt and type the name again.
 */
export async function typeControl(target: Locator, name: string, checkScreen: () => Promise<void> = async () => undefined): Promise<boolean> {
  await focusControl(target, checkScreen);
  const { keyboard } = target.page();
  await keyboard.press('Control+A');
  for (const character of name) {
    if (!(await target.evaluateAll(elements => elements.some(element => element === document.activeElement)))) return false;
    await keyboard.type(character, { delay: 45 + Math.random() * 65 });
  }
  if (await target.inputValue({ timeout: 500 }) !== name) throw new Error('The focused control did not accept the text');
  return true;
}

async function findFocusedFrame(page: Page) {
  let frame = page.mainFrame();
  for (;;) {
    const child = await frame.locator('iframe:focus, frame:focus').elementHandle({ timeout: 100 }).catch(() => null);
    if (!child) return frame;
    const content = await child.contentFrame();
    await child.dispose();
    if (!content) return frame;
    frame = content;
  }
}

export const visibleControl = (root: Page | Frame, target: Locator) => target.and(root.locator(':visible')).first();

export function namedButton(root: Page | Frame, name: RegExp) {
  return visibleControl(root, root.getByRole('button', { name }).or(root.getByRole('button').filter({ hasText: name })));
}

export async function observePointerInput(page: Page): Promise<() => number> {
  let pointerEvents = 0;
  await page.exposeBinding('__meetingBotObservedPointerInput', () => { pointerEvents++; });
  await page.addInitScript(() => {
    const report = (window as unknown as { __meetingBotObservedPointerInput(): Promise<void> }).__meetingBotObservedPointerInput;
    for (const type of ['pointermove', 'pointerdown', 'pointerup', 'wheel']) {
      addEventListener(type, event => {
        if (event.isTrusted) void report().catch(() => undefined);
      }, { capture: true, passive: true });
    }
  });
  return () => pointerEvents;
}

export async function logKeyboardFailure(page: Page, root: Page | Frame, stage: string, error: unknown,
  logger: Logger, userId: string, botId?: string): Promise<void> {
  const url = new URL(root.url());
  logger.error(stage, {
    error,
    url: url.origin + url.pathname,
    focused: await describeKeyboardFocus(page).catch(() => null),
    bodyText: (await root.locator('body').innerText({ timeout: 1000 }).catch(() => '')).slice(0, 500),
  });
  try {
    await uploadDebugImage(await page.screenshot({ type: 'png', fullPage: true, timeout: 2000 }), stage, userId, logger, botId);
  } catch (screenshotError) {
    logger.warn('Unable to save keyboard failure screenshot', { stage, error: screenshotError });
  }
}
