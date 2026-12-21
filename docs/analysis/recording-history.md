# Recording and History

## Capture and compression

An unclean Docker restart could leave stale PulseAudio sockets and Xvfb locks even though their processes were gone.
[PR #8](https://github.com/ibreakshit/meeting-bot/pull/8) carried the fix to clear worker-owned runtime files and verify that audio and display are ready at startup.

Meet capture needed to keep the stage visible while the People panel supplied speaker evidence.
The first stage-crop trial kept a stable output canvas but Chrome still captured UI pixels when the panel overlaid the stage during its opening animation.
That live gate failed and held the initial rollout.
The follow-up in [PR #19](https://github.com/ibreakshit/meeting-bot/pull/19) excluded overlapping panels from the capture.
The [join investigation](../troubleshooting/2026-11-29-join-reliability-investigation.md) covers admission and recorder startup separately.

On one 30.822-second WebM sample, the FFmpeg automatic frame-rate path duplicated frames to 1,000 fps.
Changing only the sync mode to variable frame rate matched the source count of 796 video packets and preserved the measured duration.

| MP4 encode | Wall time | Video packets | Output size |
| --- | ---: | ---: | ---: |
| Automatic frame rate | 59.36 s | 30,657 | 7.43 MB |
| Variable frame rate | 3.14 s | 796 | 1.23 MB |

The faster preset alone still duplicated frames, and fixed 15 fps discarded source frames.
[PR #13](https://github.com/ibreakshit/meeting-bot/pull/13) adopted variable frame rate and kept the existing quality and resolution bounds.
The benchmark measures one clip on uvm and leaves full-meeting speed dependent on the recording.
The earlier compression rollout had established that the worker should upload the original if a candidate fails validation or offers no size savings.
Browser checks used installed Chrome for H.264 playback when bundled Chromium lacked codec support.
See [known issues](../troubleshooting/known-issues.md) for earlier observations.

## History

Workers already reported encoding and upload progress, but History indexed a dispatch only when a terminal result or another terminal path arrived.
[PR #13](https://github.com/ibreakshit/meeting-bot/pull/13) indexed the dispatch at processing time so the same History row could show encoding, upload and later transcription progress.
[PR #18](https://github.com/ibreakshit/meeting-bot/pull/18) added recording and artifact deletion with guards for in-flight work and retry after partial failure.
[PR #30](https://github.com/ibreakshit/meeting-bot/pull/30) paginated all retained History, fixing a view that could appear empty when a bounded fetch missed older matching results.
