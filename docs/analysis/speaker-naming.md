# Speaker naming

Calendar metadata supplies terms to ASR and helps reconcile participant display names where there is evidence of identity.
Invitees and speakers are different populations, and names are assigned using time-aligned speech from diarization and observations of the meeting UI.
The [calendar-hint experiment](transcript-experiments.md#calendar-hints) measures vocabulary effects separately.

The November vision trials read tightly cropped indicators more reliably than full meeting screenshots.
The full-gallery cases needed better evidence for several participants speaking at once, so automatic naming was deferred at the first rollout.
The project later used direct UI observations for Meet, Teams and Zoom.
See the [vision validation](../testing/transcripts/2026-11-04-vision-validation.md).

## Meet

[PR #16](https://github.com/ibreakshit/meeting-bot/pull/16) captured names and speech activity from the People panel.
UI speech intervals can start late or end early relative to words, so brief speakers could fall below the match threshold.
[PR #22](https://github.com/ibreakshit/meeting-bot/pull/22) padded observations by 250 ms on each side and merged overlapping intervals for each participant.
The best match must cover at least 60% of the diarized speaker's talk time and account for at least 60% of the overlap across observed names.
Unmatched voices retain anonymous labels.

One room identity can contain several distinct voices, such as people sharing a microphone.
[PR #26](https://github.com/ibreakshit/meeting-bot/pull/26) kept those diarized voices separate by numbering the shared name by matched talk time, highest first.
An offline replay of three stored timelines and a smoke test of the display, TXT, SRT and VTT outputs verified the behavior.
[PR #23](https://github.com/ibreakshit/meeting-bot/pull/23) added label-only revisions for stored Meet transcripts, preserving text and timing.

## Teams and Zoom

[PR #24](https://github.com/ibreakshit/meeting-bot/pull/24) extended participant timelines to Teams and Zoom.
Teams used video tile names and the opacity of the speaking outline.
Zoom used the active-speaker state when available and required captured audio activity in the default single-tile view, which can keep showing the last speaker during silence.
Muted, pinned and spotlighted tiles were excluded from that single-tile inference.
Controlled alternating speech yielded matching intervals in both clients, with the bot excluded.
Overlapping speech in an earlier Zoom run produced a wrong label because a single visible tile and mixed audio could not reliably distinguish concurrent talkers.
