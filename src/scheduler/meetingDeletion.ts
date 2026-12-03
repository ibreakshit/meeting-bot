import { AbortMultipartUploadCommand, DeleteObjectCommand, GetBucketVersioningCommand,
  ListMultipartUploadsCommand, ListObjectVersionsCommand, paginateListObjectsV2 } from '@aws-sdk/client-s3';
import type { S3Client } from '@aws-sdk/client-s3';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { transcriptJobId } from '../transcription/queue';
import { participantTimelineKey } from '../lib/meetingContext';
import { encodeFileNameSafebase64 } from '../util/strings';
import { calendarKey, instanceKey } from './group';
import type { DispatchRecord, SchedulerState } from './types';

export function purgeCalendarOccurrences(state: SchedulerState, members: Set<string>): void {
  for (const calendar of state.calendars) {
    const source = calendarKey(calendar.accountId, calendar.id);
    calendar.events = calendar.events.filter(event => !members.has(instanceKey(event, source)));
  }
  for (const member of members) delete state.overrides[member];
}

export async function eraseMeetingObjects(client: S3Client, bucket: string, meeting: DispatchRecord, transcriptIds: string[]): Promise<void> {
  const storage = meeting.recording?.storage;
  if (meeting.recording && (storage?.provider !== 's3' || storage.bucket !== bucket || !storage.key)) {
    throw new Error('Recording storage is unavailable');
  }
  const prefixes = new Map<string, boolean>();
  const knownTranscriptIds = new Set(transcriptIds);
  if (storage?.key && meeting.recording) {
    prefixes.set(storage.key, false);
    prefixes.set(participantTimelineKey(storage.key, meeting.botId), false);
    knownTranscriptIds.add(transcriptJobId({ botId: meeting.botId, recordingId: meeting.recording.recordingId, bucket, key: storage.key }));
  }
  for (const id of knownTranscriptIds) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid transcript identity');
    prefixes.set(`meeting-bot/transcripts/${id}/`, true);
  }
  if (!prefixes.size) return;

  const signal = AbortSignal.timeout(60_000);
  const options = { abortSignal: signal };
  const { Status } = await client.send(new GetBucketVersioningCommand({ Bucket: bucket }), options);
  for (const [prefix, recursive] of prefixes) {
    const matches = (key?: string): key is string => Boolean(key && (recursive ? key.startsWith(prefix) : key === prefix));
    // List before mutating so pagination markers continue to refer to existing versions.
    if (Status === 'Enabled' || Status === 'Suspended') {
      const versions: { key: string; versionId: string }[] = [];
      let KeyMarker: string | undefined;
      let VersionIdMarker: string | undefined;
      do {
        const page = await client.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: prefix, KeyMarker, VersionIdMarker }), options);
        for (const entry of [...page.Versions || [], ...page.DeleteMarkers || []]) {
          if (!matches(entry.Key)) continue;
          if (!entry.VersionId) throw new Error('Missing object version identity');
          versions.push({ key: entry.Key, versionId: entry.VersionId });
        }
        KeyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
        VersionIdMarker = page.NextVersionIdMarker;
        if (page.IsTruncated && !KeyMarker) throw new Error('Missing version page marker');
      } while (KeyMarker);
      for (const { key, versionId } of versions) {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key, VersionId: versionId }), options);
      }
    } else if (recursive) {
      // Exact recording and participant keys can be deleted directly in an unversioned bucket.
      const keys: string[] = [];
      for await (const page of paginateListObjectsV2({ client }, { Bucket: bucket, Prefix: prefix }, options)) {
        for (const entry of page.Contents || []) if (matches(entry.Key)) keys.push(entry.Key);
      }
      for (const key of keys) await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), options);
    } else {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: prefix }), options);
    }

    let KeyMarker: string | undefined;
    let UploadIdMarker: string | undefined;
    const uploads: { key: string; id: string }[] = [];
    do {
      const page = await client.send(new ListMultipartUploadsCommand({ Bucket: bucket, Prefix: prefix, KeyMarker, UploadIdMarker }), options);
      for (const upload of page.Uploads || []) {
        if (matches(upload.Key) && upload.UploadId) uploads.push({ key: upload.Key, id: upload.UploadId });
      }
      KeyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
      UploadIdMarker = page.NextUploadIdMarker;
      if (page.IsTruncated && !KeyMarker) throw new Error('Missing multipart page marker');
    } while (KeyMarker);
    for (const { key, id } of uploads) {
      try { await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: id }), options); }
      catch (error) { if (!(error instanceof Error) || error.name !== 'NoSuchUpload') throw error; }
    }
  }
}

async function entries(path: string): Promise<string[]> {
  try { return await readdir(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}

export async function eraseWorkerArtifacts(meeting: DispatchRecord, workerRoots: string[]): Promise<void> {
  const user = meeting.payload.userId;
  if (!user || /[\\/]/.test(user) || user === '.' || user === '..' || !/^[\w-]+$/.test(meeting.botId)) {
    throw new Error('Meeting identity cannot be used for worker file cleanup');
  }
  const stem = encodeFileNameSafebase64(`${user}${meeting.botId}0`);
  for (const root of workerRoots) {
    const path = join(root, 'recordings', user);
    for (const filename of await entries(path)) {
      if (filename.startsWith(stem + '.')) await rm(join(path, filename), { force: true });
    }
    const raw = join(root, 'recordings');
    for (const filename of await entries(raw)) {
      if (filename.startsWith(`recording-${meeting.botId}.`)) await rm(join(raw, filename), { force: true });
    }
    await rm(join(root, 'debug', `user-${encodeURIComponent(user)}`, `bot-${encodeURIComponent(meeting.botId)}`), { recursive: true, force: true });
  }
}
