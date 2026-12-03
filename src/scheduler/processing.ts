import { transcriptJobId } from '../transcription/queue';
import type { TranscriptQueue } from '../transcription/queue';
import type { DispatchRecord, SchedulerConfig } from './types';

export type RecordingProgress = Awaited<ReturnType<typeof recordingProgress>>;

export async function recordingProgress(record: DispatchRecord, config: SchedulerConfig, transcriptQueue?: Pick<TranscriptQueue, 'get'>) {
  if (record.deleting) return { videoState: 'unavailable', recordingReady: false,
    originalState: 'unavailable', correctionState: 'unavailable', deleting: true };
  const recording = record.recording;
  const location = recording?.storage;
  const recordingReady = Boolean(recording && !recording.locationConflict && location?.provider === 's3' && location.bucket === config.s3.bucket && location.key);
  const stage = record.logs?.filter(log => log.category === 'RecordingProcessing').slice(-1)[0]?.subCategory;
  // A terminal outcome or lost worker takes precedence over its last progress report.
  const videoState = recordingReady ? 'ready' : record.outcome?.conflict || record.state === 'unknown' ? 'unknown'
    : record.outcome?.status === 'failed' ? 'failed'
      : record.state === 'removed' || record.outcome ? 'unavailable'
        : stage === 'encoding' || stage === 'uploading' || stage === 'failed' ? stage : 'waiting';
  const manifest = recordingReady && recording && location?.key && transcriptQueue
    ? await transcriptQueue.get(transcriptJobId({ botId: record.botId, recordingId: recording.recordingId, bucket: config.s3.bucket, key: location.key })) : null;
  const pendingState = ['failed', 'unavailable', 'unknown'].includes(videoState) ? 'unavailable' : 'waiting';
  return { videoState, recordingReady,
    originalState: manifest?.originalState || (config.transcriptionEnabled ? pendingState : 'unavailable'),
    correctionState: manifest?.correctionState || (config.transcriptionEnabled ? pendingState : 'unavailable') };
}
