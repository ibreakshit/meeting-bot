# Meeting-bot research

These notes summarize join, recording and transcription experiments through December 19, 2026.
Linked pull requests establish what shipped, and linked runbooks record how it was operated.

- [Meeting joins](meeting-joins.md) covers Google Meet admission and the Teams and Zoom web clients.
- [Speaker naming](speaker-naming.md) covers participant timelines, calendar context and numbered display names.
- [Transcription on m5](transcription-m5.md) covers model stages, transcript formatting and the job API cutover.
- [Recording and History](recording-history.md) covers stage capture, variable frame rates and History visibility.
- [Transcript experiments](transcript-experiments.md) covers the calendar-hint A/B and the exact-quote replay.
- [Paragraph formatting study](2026-12-04-transcript-paragraphs.md) compares Gemma E4B, E2B and the rule-based baseline.

The December 19 consolidation found the deployed recording workers, Chrome sidecars, scheduler and m5 worker traceable to main at [PR #25](https://github.com/ibreakshit/meeting-bot/pull/25), [PR #19](https://github.com/ibreakshit/meeting-bot/pull/19) and [PR #31](https://github.com/ibreakshit/meeting-bot/pull/31).
The Compose documentation merge in [PR #2](https://github.com/ibreakshit/meeting-bot/pull/2) preserved the rendered production configuration and required no rollout.
The release records and artifacts were retained for rollback.
