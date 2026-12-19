import { convert } from 'html-to-text';
import type { CalendarContact, CalendarContext } from '../lib/meetingContext';
import type { CalendarEvent } from './types';

function contact(value: CalendarContact): CalendarContact {
  return { email: value.email?.trim().slice(0, 320) || undefined, displayName: value.displayName?.trim().slice(0, 160) || undefined };
}

export function calendarContext(event: CalendarEvent): CalendarContext {
  const description = event.description && convert(event.description.slice(0, 32_768), {
    wordwrap: false, selectors: [{ selector: 'a', options: { ignoreHref: true } }, { selector: 'img', format: 'skip' }]
  }).replace(/\s+/g, ' ').trim().slice(0, 2000);
  return { title: event.summary?.trim().slice(0, 200) || undefined, description: description || undefined,
    organizer: event.organizer ? contact(event.organizer) : undefined,
    attendees: (event.attendees || []).map(contact) };
}
