import type { Page } from 'playwright';
import type { Logger } from 'winston';
import type { ParticipantTimeline } from '../lib/meetingContext';
import type { IUploader } from '../middleware/disk-uploader';

export interface ParticipantSample {
  time: number;
  participants: { id: string; name: string; speaking: boolean }[];
}

interface ParticipantReader<Sample extends ParticipantSample> {
  read(botName: string): Promise<Sample>;
  close?(): Promise<void>;
}

export function trackParticipants<Sample extends ParticipantSample>(
  page: Page,
  botName: string,
  recordingStart: number,
  logger: Logger,
  platform: string,
  openReader: () => ParticipantReader<Sample> | Promise<ParticipantReader<Sample>>,
  { onSample, requireSpeech = false }: {
    onSample?: (sample: Sample, elapsed: number) => Promise<void>;
    requireSpeech?: boolean;
  } = {},
) {
  const intervalMs = 250;
  const namesById = new Map<string, string>();
  const active = new Map<string, { name: string; start: number }>();
  const intervals: ParticipantTimeline['intervals'] = [];
  let reader: ParticipantReader<Sample> | undefined;
  let next: NodeJS.Timeout | undefined;
  let stopped = false;
  let samples = 0;
  let lastTime = 0;

  const finishTurn = (id: string, end: number) => {
    const start = active.get(id);
    if (start && end > start.start) intervals.push({ ...start, end });
    active.delete(id);
  };

  async function poll() {
    if (stopped || page.isClosed()) return;
    const started = performance.now();
    try {
      reader ||= await openReader();
      if (stopped) {
        await reader.close?.().catch(() => undefined);
        return;
      }
      const sample = await reader.read(botName);
      if (stopped) return;
      samples++;
      const elapsed = Math.max(0, (sample.time - recordingStart) / 1000);
      if (lastTime && elapsed - lastTime > 0.75) {
        for (const id of active.keys()) finishTurn(id, lastTime + intervalMs / 1000);
      }
      lastTime = elapsed;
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
      await onSample?.(sample, lastTime);
    } catch {
      if (!stopped) logger.warn(`${platform} participant DOM unavailable`, { samples });
      void reader?.close?.().catch(() => undefined);
      reader = undefined;
      return;
    }
    if (!stopped) next = setTimeout(() => { void poll(); }, Math.max(0, intervalMs - (performance.now() - started)));
  }

  void poll();
  return (recordingEnd?: number): ParticipantTimeline => {
    stopped = true;
    if (next) clearTimeout(next);
    void reader?.close?.().catch(() => undefined);
    const end = Math.min(recordingEnd ?? Infinity, lastTime + intervalMs / 1000);
    for (const id of active.keys()) finishTurn(id, end);
    const names = [...new Set(namesById.values())];
    // A shared display name cannot identify a particular participant.
    const nameCounts = new Map<string, number>();
    for (const name of namesById.values()) nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
    const turns = intervals.filter(turn => nameCounts.get(turn.name) === 1 && turn.start < end)
      .map(turn => ({ ...turn, end: Math.min(turn.end, end) }));
    const details = { samples, participants: names.length, speakingIntervals: turns.length };
    if (requireSpeech && !turns.length) {
      logger.warn(`${platform} participant speaking intervals unavailable`, details);
      return { names: [], intervals: [] };
    }
    if (names.length) logger.info(`${platform} participant capture finished`, details);
    else logger.warn(`${platform} participant names unavailable`, details);
    return { names, intervals: turns };
  };
}

export function saveParticipantTimeline(uploader: IUploader, timeline: ParticipantTimeline, logger: Logger, platform: string) {
  if (!timeline.names.length) return;
  try {
    uploader.setParticipantTimeline?.(timeline);
  } catch {
    logger.warn(`${platform} participant timeline could not be saved`);
  }
}
