export interface CalendarContact {
  email?: string;
  displayName?: string;
}

export interface CalendarContext {
  title?: string;
  description?: string;
  organizer?: CalendarContact;
  attendees: CalendarContact[];
}

export interface ParticipantTimeline {
  names: string[];
  intervals: { name: string; start: number; end: number }[];
}

export const participantTimelineKey = (recordingKey: string, botId: string) => `${recordingKey}.${encodeURIComponent(botId)}.participants.json`;
