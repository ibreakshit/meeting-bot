import type { Page } from 'playwright';
import type { ParticipantSample } from './participantTimeline';

export function openTeamsParticipantReader(page: Page) {
  return {
    read: (botName: string): Promise<ParticipantSample> => page.evaluate(nameToExclude => {
      const occurrences = new Map<string, number>();
      const participants = [...document.querySelectorAll('[data-stream-type="Video"][data-tid]')].flatMap(tile => {
        const name = tile.getAttribute('data-tid')?.trim();
        if (!name || name === nameToExclude || !tile.getClientRects().length) return [];
        const occurrence = (occurrences.get(name) || 0) + 1;
        occurrences.set(name, occurrence);
        const ring = tile.querySelector('[data-tid="voice-level-stream-outline"]');
        // Teams toggles the ::after opacity on this stable element as speech starts and stops.
        const style = ring && getComputedStyle(ring, '::after');
        const speaking = Boolean(style && style.content !== 'none' && style.content !== 'normal' && Number(style.opacity) > 0.5);
        return [{ id: JSON.stringify([name, occurrence]), name, speaking }];
      });
      return { time: performance.timeOrigin + performance.now(), participants };
    }, botName)
  };
}
