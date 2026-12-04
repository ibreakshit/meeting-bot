import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { groupDispatches, meetingTitle, pendingDispatch, scheduleGroup, visibleHistory } from './meetingRead';
import type { recordingProgress } from './processing';
import type { DispatchRecord, RuntimeView } from './types';
import type { TranscriptView } from '../transcription/types';

interface MeetingReads {
  dispatches(): Promise<DispatchRecord[]>;
  history(): Promise<DispatchRecord[]>;
  schedule(): RuntimeView;
  progress(record: DispatchRecord): ReturnType<typeof recordingProgress>;
  transcript(id: string): Promise<TranscriptView | undefined>;
}

const range = {
  from: z.iso.datetime({ offset: true }).optional().describe('Inclusive meeting start, in ISO 8601'),
  to: z.iso.datetime({ offset: true }).optional().describe('Exclusive meeting start, in ISO 8601'),
};
const paging = {
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  limit: z.number().int().min(1).max(50).default(20),
};
const id = z.string().min(1).max(256).describe('Meeting ID returned by list_meeting_history');
const upcomingInput = { ...range, ...paging };
const historyInput = { ...upcomingInput, title: z.string().max(256).optional().describe('Case-insensitive title substring') };
const meetingInput = { id };
const transcriptInput = { id, ...paging, revision: z.string().max(256).optional(), format: z.enum(['lines', 'text']).default('lines') };
const iso = (time: number) => new Date(time).toISOString();
const inRange = (start: number, from?: string, to?: string) =>
  (!from || start >= Date.parse(from)) && (!to || start < Date.parse(to));
const nextOffset = (offset: number, count: number, total: number) => offset + count < total ? offset + count : null;
const unavailable = { status: 'not_found', message: 'Meeting unavailable.' };

function meetingInfo(meeting: DispatchRecord) {
  const attendees = meeting.calendarContext?.attendees;
  return {
    id: meeting.botId, title: meetingTitle(meeting), start: iso(meeting.scheduledStart), end: iso(meeting.scheduledEnd),
    durationSeconds: meeting.recording?.duration ?? Math.max(0, (meeting.scheduledEnd - meeting.scheduledStart) / 1000),
    platform: meeting.payload.provider, link: meeting.payload.url, botState: meeting.state,
    participants: Array.isArray(attendees) ? attendees.map(person => person.displayName || person.email).filter(Boolean) : [],
  };
}

export function meetingMcp(read: MeetingReads, prefix: string) {
  const server = new McpServer({ name: 'meeting-bot', version: '1.0.0' });
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const result = (tool: string, body: Record<string, unknown>, count: number) => {
    console.info('meeting-mcp', { prefix, tool, count });
    return { structuredContent: body, content: [{ type: 'text' as const, text: JSON.stringify(body) }] };
  };
  const safe = async (tool: string, run: () => Promise<{ body: Record<string, unknown>; count: number }>) => {
    try {
      const { body, count } = await run();
      return result(tool, body, count);
    } catch {
      return { ...result(tool, { status: 'unavailable', message: 'Meeting data could not be retrieved.' }, 0), isError: true };
    }
  };
  const byId = async (meetingId: string) => (await read.dispatches()).find(record => record.botId === meetingId && !record.deleting);
  server.registerTool<never, typeof upcomingInput>('list_upcoming_meetings', { description: 'List the upcoming meetings on your scheduler, including skip decisions and pending bot executions.', inputSchema: upcomingInput, annotations },
    ({ from, to, offset, limit }) => safe('list_upcoming_meetings', async () => {
      const now = Date.now();
      const dispatches = (await read.dispatches()).filter(record => !record.deleting);
      const groups = read.schedule().groups;
      const visible = new Set<string>();
      const scheduled = groups.flatMap(group => {
        const records = groupDispatches(group, dispatches);
        records.forEach(record => visible.add(record.botId));
        if (group.end <= now || !inRange(group.start, from, to)) return [];
        const { title, link } = scheduleGroup(group);
        return [{ title, start: iso(group.start), end: iso(group.end), platform: link?.provider ?? null, link: link?.url ?? null,
          willJoin: group.join, botState: records[0]?.state || 'pending', id: records[0]?.botId }];
      });
      const retained = dispatches.filter(record => !visible.has(record.botId) && pendingDispatch(record) && inRange(record.scheduledStart, from, to))
        .map(record => ({ id: record.botId, title: meetingTitle(record), start: iso(record.scheduledStart), end: iso(record.scheduledEnd),
          platform: record.payload.provider, link: record.payload.url, willJoin: true, botState: record.state }));
      const all = [...scheduled, ...retained].sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
      const meetings = all.slice(offset, offset + limit);
      return { body: { meetings, nextOffset: nextOffset(offset, meetings.length, all.length) }, count: meetings.length };
    }));
  server.registerTool<never, typeof historyInput>('list_meeting_history', { description: 'List completed and failed executions from your seven-day meeting history, newest meeting first. Use the returned IDs with get_meeting or get_transcript.',
    inputSchema: historyInput, annotations },
  ({ from, to, offset, limit, title }) => safe('list_meeting_history', async () => {
    const all = visibleHistory(await read.history()).filter(record => !record.deleting && inRange(record.scheduledStart, from, to)
      && (!title || meetingTitle(record).toLowerCase().includes(title.toLowerCase())))
      .sort((a, b) => b.scheduledStart - a.scheduledStart || a.botId.localeCompare(b.botId));
    const meetings = await Promise.all(all.slice(offset, offset + limit).map(async record => ({ ...meetingInfo(record), processing: await read.progress(record) })));
    return { body: { meetings, nextOffset: nextOffset(offset, meetings.length, all.length) }, count: meetings.length };
  }));
  server.registerTool<never, typeof meetingInput>('get_meeting', { description: 'Get a meeting’s schedule, participants, outcome and recording/transcript processing status by ID.', inputSchema: meetingInput, annotations },
    ({ id }) => safe('get_meeting', async () => {
      const record = await byId(id);
      return record ? { body: { meeting: { ...meetingInfo(record), outcome: record.outcome?.status ?? null, processing: await read.progress(record) } }, count: 1 }
        : { body: unavailable, count: 0 };
    }));
  server.registerTool<never, typeof transcriptInput>('get_transcript', { description: 'Read the published transcript by meeting ID. Timestamps are seconds from recording start. Pass nextOffset and revision to continue a long transcript.',
    inputSchema: transcriptInput, annotations },
  ({ id, offset, limit, revision, format }) => safe('get_transcript', async () => {
    const record = await byId(id);
    if (!record) return { body: unavailable, count: 0 };
    const transcript = await read.transcript(id);
    if (!transcript?.selectedRevision) {
      const state = transcript?.originalState || (await read.progress(record)).originalState;
      if (state === 'failed') return { body: { status: 'failed', message: 'Transcript processing failed.' }, count: 0 };
      if (['queued', 'running', 'waiting'].includes(state)) return { body: { status: 'processing', message: 'The transcript is still processing.' }, count: 0 };
      return { body: { status: 'none', message: 'No transcript is available for this meeting.' }, count: 0 };
    }
    if (revision && revision !== transcript.selectedRevision) {
      return { body: { status: 'revision_changed', message: 'The published transcript changed. Start again at offset 0.' }, count: 0 };
    }
    // Split large segments so both response formats stay bounded without dropping transcript text.
    const breaksBySegment = new Map<string, number[]>();
    for (const { segmentId, offset } of transcript.paragraphBreaks || []) {
      const offsets = breaksBySegment.get(segmentId) || [];
      offsets.push(offset);
      breaksBySegment.set(segmentId, offsets);
    }
    const all = transcript.segments.flatMap(segment => {
      const speaker = (segment.speakerName || segment.speaker || 'Unknown').slice(0, 256);
      const breaks = [...new Set(breaksBySegment.get(segment.id))].sort((a, b) => a - b);
      return (segment.text.match(/[\s\S]{1,1000}/gu) || ['']).map((text, index) => {
        const start = index * 1000;
        const paragraphBreakOffsets = breaks.filter(offset => offset >= start && offset < start + 1000).map(offset => offset - start);
        return { start: segment.start ?? null, end: segment.end ?? null, speaker, text,
          ...(paragraphBreakOffsets.length ? { paragraphBreakOffsets } : {}) };
      });
    });
    const lines = all.slice(offset, offset + limit);
    return { body: { status: 'ready', revision: transcript.selectedRevision, version: transcript.selectedVersion,
      nextOffset: nextOffset(offset, lines.length, all.length), ...(format === 'text' ? { text: lines.map(line => {
        const points = Array.from(line.text);
        for (const offset of [...(line.paragraphBreakOffsets || [])].reverse()) points.splice(offset, 0, '\n\n');
        return `${line.speaker}: ${points.join('')}`;
      }).join('\n') } : { lines }) }, count: lines.length };
  }));
  return server;
}
