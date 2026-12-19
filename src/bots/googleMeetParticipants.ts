import type { Page } from 'playwright';
import type { Logger } from 'winston';
import { trackParticipants, type ParticipantSample } from './participantTimeline';

interface MeetParticipantSample extends ParticipantSample {
  tileCount: number;
  tileSpeechAvailable: boolean;
  expectedCount: number;
  panelOpen: boolean;
}

// Serialized for CDP's isolated world. Keep its dependencies inside the function.
function readParticipants(botName: string): MeetParticipantSample {
  const tileSelector = '[data-participant-id][data-tile-media-id]';
  const list = document.querySelector('[role="list"][aria-label="Participants"], [role="list"][aria-label="참가자"], [role="region"][aria-label="In call"] [role="list"]');
  const tiles = [...document.querySelectorAll(tileSelector)];
  const microphone = /microphone|mikrofon|마이크/i;
  const presenting = /(?:pin .+ presentation|mute .+ presentation|präsentation|프레젠테이션)/i;
  const presentationIds = new Set<string>();
  const participants = new Map<string, ParticipantSample['participants'][number]>();
  let tileSpeechAvailable = false;

  function activeBars(container: Element) {
    // The observed Meet microphone animation runs one infinite animation on each of three empty bars.
    return [...container.querySelectorAll('div:has(> div:empty:first-child:nth-last-child(3))')].some(indicator =>
      [...indicator.children].every(bar => bar.matches('div:empty') &&
        bar.getAnimations().some(animation => animation.playState === 'running' && animation.effect?.getTiming().iterations === Infinity))
    );
  }

  function read(root: Element, isTile: boolean) {
    const id = root.getAttribute('data-participant-id');
    if (!id) return;
    const labels = [...root.querySelectorAll('[aria-label]')];
    if (labels.some(control => presenting.test(control.getAttribute('aria-label') || ''))) {
      presentationIds.add(id);
      participants.delete(id);
      return;
    }
    if (presentationIds.has(id)) return;
    const label = isTile
      ? root.querySelector('[data-unique-tt-id] [role="tooltip"]')?.textContent
      : root.getAttribute('aria-label');
    const name = label?.replace(/\s+/g, ' ').trim();
    if (!name || name.length > 200 || name === botName || name === `${botName} (You)`) return;
    const ariaSpeaking = labels.some(control => /^(Speaking|Currently speaking|Spricht|말하는 중)$/i.test(control.getAttribute('aria-label') || '') && control.getClientRects().length > 0);
    const mic = labels.find(control => microphone.test(control.getAttribute('aria-label') || ''));
    const speaking = ariaSpeaking || (isTile ? activeBars(root) : Boolean(mic && activeBars(mic)));
    if (isTile && speaking) tileSpeechAvailable = true;
    participants.set(id, { id, name, speaking: speaking || Boolean(participants.get(id)?.speaking) });
  }

  for (const tile of tiles) read(tile, true);
  for (const row of list?.querySelectorAll('[role="listitem"][data-participant-id]') || []) read(row, false);
  return {
    time: performance.timeOrigin + performance.now(), tileCount: tiles.length, tileSpeechAvailable,
    expectedCount: Number(document.querySelector('[data-avatar-count]')?.getAttribute('data-avatar-count')) || 0,
    panelOpen: Boolean(list || document.querySelector('[aria-label="Search for people"]')),
    participants: [...participants.values()]
  };
}

export async function openMeetParticipantReader(page: Page) {
  const session = await page.context().newCDPSession(page);
  try {
    const { frameTree } = await session.send('Page.getFrameTree');
    const { executionContextId } = await session.send('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id, worldName: 'meeting-bot-participants'
    });
    return {
      async read(botName: string): Promise<MeetParticipantSample> {
        const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
          contextId: executionContextId, expression: `(${readParticipants.toString()})(${JSON.stringify(botName)})`,
          returnByValue: true, silent: true
        });
        if (exceptionDetails || !result.value) throw new Error('Participant DOM read failed');
        return result.value as MeetParticipantSample;
      },
      close: () => session.detach()
    };
  } catch (error) {
    await session.detach().catch(() => undefined);
    throw error;
  }
}

export function trackMeetParticipants(page: Page, botName: string, recordingStart: number, logger: Logger) {
  let fallbackTried = false;
  let tileSpeechAvailable = false;
  return trackParticipants(page, botName, recordingStart, logger, 'Meet', () => openMeetParticipantReader(page), {
    async onSample(sample, elapsed) {
      tileSpeechAvailable ||= sample.tileSpeechAvailable;
      if (fallbackTried || sample.panelOpen || elapsed < 1.5 ||
          (tileSpeechAvailable && sample.expectedCount <= sample.participants.length + 1)) return;
      fallbackTried = true;
      await page.keyboard.press('Control+Alt+p').catch(() => {
        logger.warn('Meet People panel shortcut unavailable', { tileCount: sample.tileCount });
      });
    }
  });
}
