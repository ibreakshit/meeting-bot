import type { Page } from 'playwright';
import type { Logger } from 'winston';
import type { ParticipantTimeline } from '../lib/meetingContext';

interface ParticipantSample {
  time: number;
  tileCount: number;
  tileSpeechAvailable: boolean;
  expectedCount: number;
  panelOpen: boolean;
  participants: { id: string; name: string; speaking: boolean }[];
}

// Serialized for CDP's isolated world. Keep its dependencies inside the function.
function readParticipants(botName: string): ParticipantSample {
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
      async read(botName: string): Promise<ParticipantSample> {
        const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
          contextId: executionContextId, expression: `(${readParticipants.toString()})(${JSON.stringify(botName)})`,
          returnByValue: true, silent: true
        });
        if (exceptionDetails || !result.value) throw new Error('Participant DOM read failed');
        return result.value as ParticipantSample;
      },
      close: () => session.detach()
    };
  } catch (error) {
    await session.detach().catch(() => undefined);
    throw error;
  }
}

export function trackMeetParticipants(page: Page, botName: string, recordingStart: number, logger: Logger) {
  const intervalMs = 250;
  const namesById = new Map<string, string>();
  const active = new Map<string, { name: string; start: number }>();
  const intervals: (ParticipantTimeline['intervals'][number] & { id: string })[] = [];
  let reader: Awaited<ReturnType<typeof openMeetParticipantReader>> | undefined;
  let next: NodeJS.Timeout | undefined;
  let stopped = false;
  let fallbackTried = false;
  let panelObserved = false;
  let tileCount = 0;
  let tileSpeechAvailable = false;
  let samples = 0;
  let lastTime = 0;

  const finishTurn = (id: string, end: number) => {
    const start = active.get(id);
    if (start && end > start.start) intervals.push({ id, ...start, end });
    active.delete(id);
  };

  async function poll() {
    if (stopped || page.isClosed()) return;
    const started = performance.now();
    try {
      reader ||= await openMeetParticipantReader(page);
      if (stopped) {
        await reader.close().catch(() => undefined);
        return;
      }
      const sample = await reader.read(botName);
      if (stopped) return;
      samples++;
      if (lastTime && (sample.time - recordingStart) / 1000 - lastTime > 0.75) {
        for (const id of active.keys()) finishTurn(id, lastTime + intervalMs / 1000);
      }
      lastTime = Math.max(0, (sample.time - recordingStart) / 1000);
      tileCount = sample.tileCount;
      tileSpeechAvailable ||= sample.tileSpeechAvailable;
      panelObserved ||= sample.panelOpen;
      const speaking = new Set<string>();
      for (const { id, name, speaking: isSpeaking } of sample.participants) {
        namesById.set(id, name);
        if (!isSpeaking) continue;
        speaking.add(id);
        if (active.get(id)?.name !== name) {
          finishTurn(id, lastTime);
          active.set(id, { name, start: lastTime });
        }
      }
      for (const id of active.keys()) if (!speaking.has(id)) finishTurn(id, lastTime);
      if (!fallbackTried && !sample.panelOpen && lastTime >= 1.5 &&
          (!tileSpeechAvailable || sample.expectedCount > sample.participants.length + 1)) {
        fallbackTried = true;
        await page.keyboard.press('Control+Alt+p').catch(() => {
          if (!stopped) logger.warn('Meet People panel shortcut unavailable', { samples, tileCount });
        });
      }
    } catch {
      if (!stopped) logger.warn('Meet participant DOM unavailable', { samples, tileCount, panelObserved });
      void reader?.close().catch(() => undefined);
      reader = undefined;
      return;
    }
    if (!stopped) next = setTimeout(() => { void poll(); }, Math.max(0, intervalMs - (performance.now() - started)));
  }

  void poll();
  return (recordingEnd?: number): ParticipantTimeline => {
    stopped = true;
    if (next) clearTimeout(next);
    void reader?.close().catch(() => undefined);
    const end = Math.min(recordingEnd ?? Infinity, lastTime + intervalMs / 1000);
    for (const id of active.keys()) finishTurn(id, end);
    const names = [...new Set(namesById.values())];
    // A shared display name cannot identify a particular participant.
    const nameCounts = new Map<string, number>();
    for (const name of namesById.values()) nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
    const turns = intervals.filter(turn => nameCounts.get(turn.name) === 1).map(({ name, start, end }) => ({ name, start, end }));
    const details = { samples, tileCount, panelObserved, participants: names.length, speakingIntervals: turns.length };
    if (names.length) logger.info('Meet participant capture finished', details);
    else logger.warn('Meet participant names unavailable', details);
    return { names, intervals: turns };
  };
}
