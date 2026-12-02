# Known issues

## Transcription outage starting 2026-11-24

- Where: the host transcription service (`meeting-bot-transcription.service`, `src/transcription/worker.ts`), at the original WhisperX stage.
- Trigger: every recording since 2026-11-24 14:41 KST, four jobs including the 2026-12-02 production live test, ended `originalState: failed` with "Transcription failed."
  The ten jobs before that date succeeded.
  The WhisperX and Gemma tunnels on 8090 and 8091 answer, and the WhisperX Python and runner are in place.
- Why it is not diagnosed: the worker turns every non-timeout error into that one message and logs nothing, so the WhisperX output it collects (`src/transcription/whisperx.ts`) is lost.
- Risk if left: recordings upload, but no meeting gets a transcript.
- What forces the fix: any use of transcripts.
  The first step is to keep the WhisperX diagnostics somewhere private on the host so the cause can be read.
- Found during the Windows Chrome rollout ([report](2026-12-02-windows-chrome-match.md)); deferred because the transcription service is outside that change.

- Resolved on 2026-12-02 by running Vulkan stages on m5. The first failed recording produced a readable transcript in isolation and through production. See the [deployment and rollback record](../operations/2026-12-02-transcription-m5-deployment.md).

## Recording compression runs at about real time

- Where: the worker's MP4 compression before upload (`ffmpeg ... -c:v libx264 -preset medium -crf 26 -threads 2`), between "Patched WebM recording duration metadata" and "Upload ... complete".
- Trigger: the 2026-12-02 production live test's 310-second recording took 6 minutes 50 seconds to compress, at about 210% CPU, and the MP4 grew past 18 MB from a 3.5 MB WebM.
  The WebM's video stream reports `r_frame_rate=1000/1` (MediaRecorder's millisecond time base); MP4 output may then be encoded at a constant 1000 frames per second of duplicated frames.
  That cause is a hypothesis and was not verified.
- Risk if left: the worker stays busy for about the meeting's length after it ends, so a meeting right after a long one waits for the other worker or starts late.
- What forces the fix: back-to-back meetings on one worker, or long meetings.
  The first step is to compare the output's frame count with the input's and, if confirmed, set the output frame rate or `-fps_mode vfr`.
- Found during the m5 Linux Chrome rollout ([report](2026-12-02-m5-linux-chrome-match.md)); deferred because the worker's compression is outside that change.
