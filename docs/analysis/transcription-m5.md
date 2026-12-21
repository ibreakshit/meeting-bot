# Transcription on m5

## Pipeline and model decisions

The worker transcribes recorded audio with Whisper large-v3 through the WhisperX fork and the local whisper.cpp service.
The pipeline uses NeMo voice activity detection, CrispASR forced alignment for word timestamps and Nemotron diarization for anonymous speaker turns.
Participant observations are matched to those turns as described in [speaker naming](speaker-naming.md).
Gemma 4 E4B generates bounded meeting context for Whisper and proposes paragraph breaks for long speaker turns.
The [paragraph study](2026-12-04-transcript-paragraphs.md) records the model comparison, and the [paragraph rollout](../operations/2026-12-04-transcript-paragraphs.md) shows how validated offsets reach the drawer, API and exports.
Paragraph formatting leaves the recognized words intact.

[PR #15](https://github.com/ibreakshit/meeting-bot/pull/15) made the original transcript final when correction is skipped.
Automatic correction was turned off in production on December 3 and remained off at the m5 cutover.
The [exact-quote replay](transcript-experiments.md#exact-quote-replay) showed that fixing proposal placement alone would let through more harmful edits than real fixes, with substantial added runtime.

## From the SSH bridge to leased jobs

The migration from m6 to uvm left a local Vulkan dependency behind, so VAD failed before the first Whisper request even though Whisper and Gemma were available through the bridge.
The December 2 recovery staged the Python runner and job inputs on m5 over SSH, while uvm still owned the job and artifacts.
See the [historical recovery and rollback record](../operations/2026-12-02-transcription-m5-deployment.md).

[PR #31](https://github.com/ibreakshit/meeting-bot/pull/31) moved the whole worker onto m5, where the models run locally.
The scheduler continues to own queue state and manifests, and the m5 worker claims and renews jobs through the scheduler API and writes immutable transcript revisions.
The cutover verified a copied recording through History progress, numbered speaker labels, paragraph formatting and a ready transcript.
A retry verified that the m5 path recovered the existing original through the scheduler and kept that revision when correction was skipped.
The old uvm unit was disabled, and the archived unit and adapter were retained for rollback.
See the [cutover plan and rollback](../planning/2026-12-19-m5-transcription-worker.md).
