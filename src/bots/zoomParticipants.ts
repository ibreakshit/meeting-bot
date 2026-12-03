import type { Frame, Page } from 'playwright';
import type { ParticipantSample } from './participantTimeline';

export function openZoomParticipantReader(client: Page | Frame, hasTabAudio?: () => Promise<boolean>) {
  return {
    async read(botName: string): Promise<ParticipantSample> {
      const sample = await client.evaluate(nameToExclude => {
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
          const pinned = footer.querySelector('.video-avatar__avatar-footer--pin-icon, .video-avatar__avatar-footer--spotlight-icon');
          const selectedSpeaker = tile.classList.contains('single-main-container__video-frame') && !muted && !pinned;
          return [{ id: JSON.stringify([name, occurrence]), name, speaking: active && !muted, selectedSpeaker }];
        });
        return { time: performance.timeOrigin + performance.now(), participants };
      }, botName);
      // The single tile retains the last speaker during silence. Require audio from the captured tab.
      const audioActive = sample.participants.some(participant => participant.selectedSpeaker) && await hasTabAudio?.();
      const participants = sample.participants.map(({ selectedSpeaker, speaking, ...participant }) => ({
        ...participant,
        speaking: speaking || Boolean(selectedSpeaker && audioActive)
      }));
      return { time: sample.time, participants };
    }
  };
}
