import type { DispatchRecord, MeetingGroup } from './types';

const platforms = { google: 'Google Meet', microsoft: 'Microsoft Teams', zoom: 'Zoom' };

export function manualTitle(record: DispatchRecord) {
  return `Manual ${platforms[record.payload.provider] || 'meeting'} invitation`;
}

export function meetingTitle(record: DispatchRecord) {
  return record.meetingTitle?.trim() || (record.source === 'manual' ? manualTitle(record) : platforms[record.payload.provider]);
}

export function scheduleGroup(group: MeetingGroup) {
  const link = group.primary?.link || group.members.find(member => member.link)?.link;
  const title = [...new Set(group.members.map(member => member.event.summary || 'Untitled meeting'))].join(' / ');
  return { title, link, platform: link ? platforms[link.provider] : 'No supported platform' };
}

export function groupDispatches(group: MeetingGroup, records: DispatchRecord[]) {
  return records.filter(record => record.memberInstanceKeys.some(key => group.memberKeys.includes(key)));
}

export function pendingDispatch(record: DispatchRecord) {
  return ['queued', 'picked_up', 'unknown'].includes(record.state);
}

export function visibleHistory(records: DispatchRecord[], now = Date.now()) {
  const cutoff = now - 7 * 86400000;
  return records.filter(record => record.deleting || record.pushedAt >= cutoff);
}
