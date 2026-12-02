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
