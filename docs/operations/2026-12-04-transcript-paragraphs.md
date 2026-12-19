# Transcript paragraph rollout

The transcription worker publishes paragraph break offsets after speaker labeling. The scheduler uses the same immutable display revision for the drawer and its transcript API. TXT adds paragraph spacing and SRT/VTT add inline breaks when a break can be located safely inside a cue.

## Browser verification

Chromium rendered the same two breaks in synthetic English and Korean transcripts at desktop and phone widths. The checks verified the rendered text and absence of horizontal overflow.

- Desktop (1440 px). [English](assets/2026-12-04-transcript-paragraphs/en-1440.png), [Korean](assets/2026-12-04-transcript-paragraphs/ko-1440.png)
- Phone (390 px). [English](assets/2026-12-04-transcript-paragraphs/en-390.png), [Korean](assets/2026-12-04-transcript-paragraphs/ko-390.png)

## Deploy and restore

On uvm, confirm the scheduler and recording workers are idle and the transcription queue has no pending work or leases. Confirm the previous scheduler rollout is healthy. Use the current scheduler Compose file list and preserve its MCP dependencies and state volumes. Append a source-only override pointing to a build of the merged commit. Recreate only `calendar-scheduler` and restart only the `meeting-bot-transcription` user unit after updating its working directory and executable path.

The private release directory is `/home/ibreakshit/orca/releases/meeting-bot/transcript-paragraphs-20261204`. It holds the before and after Compose file lists, the transcription drop-in path, hashes, health checks and the per-meeting backfill results. To restore the service code, remove the new transcription drop-in and restart the user unit after a daemon reload. Recreate only the scheduler with the saved previous Compose file list. Verify health and restore prior transcript pointers separately if needed. [Formatting backfill and pointer rollback](calendar-scheduler.md)
