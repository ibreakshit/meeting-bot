import type { Frame, Page } from 'playwright';
import type { ParticipantSample } from './participantTimeline';

export function openZoomParticipantReader(client: Page | Frame) {
  return {
    read: (botName: string): Promise<ParticipantSample> => client.evaluate(nameToExclude => {
      const occurrenceByName = new Map<string, number>();
      const participants = [...document.querySelectorAll('.video-avatar__avatar-footer--main')].flatMap(footer => {
        const tile = footer.closest('[class*="__video-frame"]');
        const name = footer.querySelector(':scope > span[role="none"]')?.textContent?.trim();
        if (!tile || !name || name === nameToExclude ||
            !tile.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return [];
        const occurrence = (occurrenceByName.get(name) || 0) + 1;
        occurrenceByName.set(name, occurrence);
        // Zoom adds the active modifier to the speaking tile in gallery and speaker layouts.
        const active = [...tile.classList].some(token => token.endsWith('__video-frame--active'));
        const muted = footer.querySelector('.video-avatar__avatar-footer--view-mute-computer, .video-avatar__avatar-footer--view-mute-phone');
        return [{ id: JSON.stringify([name, occurrence]), name, speaking: active && !muted }];
      });
      return { time: performance.timeOrigin + performance.now(), participants };
    }, botName)
  };
}
