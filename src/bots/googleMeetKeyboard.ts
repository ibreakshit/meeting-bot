import type { Locator, Page } from 'playwright';

const joinNow = /^(Join now|Jetzt teilnehmen|지금 (?:참여|참가))$/i;
const join = /^(Ask to join(?: anyway)?|Join anyway|Teilnahme erbitten|Trotzdem teilnehmen|참여 요청|참가 요청|그래도 참여)$/i;
const guestName = /^(Your name|Name|What['’]s your name\??|Enter your name(?: to join)?|Ihr Name|이름(?:이 무엇인가요\?|을 입력하세요[.]?)?)$/i;
const signInTip = /^(Sign in with your Google Account|Google 계정으로 로그인(?:하세요)?)[.!]?$/i;

export function googleMeetControls(page: Page) {
  const button = (name: RegExp) => page.getByRole('button', { name });
  const joinButton = (name: RegExp) => button(name).or(
    // The visible label can omit device status included in the accessible name.
    page.getByRole('button').filter({ hasText: name })
  );
  const dismiss = page.getByRole('button', { name: /^(Got it|확인|알겠습니다|이해했습니다|Verstanden)[.!]?$/i });
  return {
    withoutMicrophone: button(/^(Continue without (?:a )?microphone(?: and camera)?|Ohne Mikrofon(?: und Kamera)? fortfahren|마이크(?:와 카메라)? 없이 계속)(?:하기)?$/i),
    dismissTip: page.getByRole('dialog').locator(':visible').and(dismiss),
    signInTip: page.getByText(signInTip),
    dismiss,
    guest: button(/^(Continue as (?:a )?guest|Als Gast fortfahren|게스트로 계속(?:하기)?|게스트로 참여)$/i),
    name: page.getByRole('textbox', { name: guestName }).or(
      page.locator('input:is([type="text"], :not([type])):not([readonly])').and(
        page.getByRole('textbox', { name: '', exact: true })
      ).and(page.locator('body').filter({ hasText: /What['’]s your name|Enter your name to join|이름이 무엇인가요|참가하려면 이름을 입력/i }).locator('input'))
    ),
    join: joinButton(join).or(joinButton(joinNow)),
    confirm: page.getByRole('dialog').getByRole('button').and(joinButton(joinNow)),
  };
}

export async function describeMeetFocus(page: Page) {
  const focused = await page.locator(':focus').elementHandle({ timeout: 300 }).catch(() => null);
  if (!focused) return null;
  try {
    const snapshot = await page.accessibility.snapshot({ root: focused, interestingOnly: false });
    return snapshot && { role: snapshot.role, name: snapshot.name.slice(0, 120) };
  } finally {
    await focused.dispose();
  }
}

export async function focusMeetControl(target: Locator, checkScreen: () => Promise<void>): Promise<void> {
  const page = target.page();
  for (let tabs = 0; tabs <= 30; tabs++) {
    // Playwright resolves the role and accessible name, then compare with the actual focus.
    if (await target.evaluateAll(elements => elements.some(element => element === document.activeElement))) return;
    if (tabs === 30 || !(await target.isVisible())) break;
    await checkScreen();
    await page.keyboard.press('Tab');
  }
  throw new Error('Could not reach the Google Meet control by Tab');
}

export async function pressMeetControl(target: Locator, checkScreen: () => Promise<void>): Promise<void> {
  await focusMeetControl(target, checkScreen);
  await target.page().keyboard.press('Enter');
}

/**
 * Types the guest name. Returns false when Meet moves focus to a new prompt part way,
 * so the caller can handle the prompt and type the name again.
 */
export async function typeMeetName(target: Locator, name: string, checkScreen: () => Promise<void>): Promise<boolean> {
  await focusMeetControl(target, checkScreen);
  const { keyboard } = target.page();
  await keyboard.press('Control+A');
  for (const character of name) {
    if (!(await target.evaluateAll(elements => elements.some(element => element === document.activeElement)))) return false;
    await keyboard.type(character, { delay: 45 + Math.random() * 65 });
  }
  if (await target.inputValue({ timeout: 500 }) !== name) throw new Error('Google Meet did not accept the guest name');
  return true;
}
