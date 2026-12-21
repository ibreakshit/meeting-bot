# Meeting joins

## Google Meet

The November incident combined late or missed dispatches with a separate refusal on the guest join path.
An existing sidecar profile was repeatedly refused while a fresh profile could reach the guest page.
That comparison measured guest-page access, with host admission still to verify.
See the [November join investigation](../troubleshooting/2026-11-29-join-reliability-investigation.md).

In the December comparison, the Mac mini hosted controlled meetings and win11-2 ran the Windows Chrome guest.
A person joined anonymously from win11-2, while QEMU-driven, Playwright and production-bot attempts were refused in another comparison.
A QEMU pointer follow-up and a VPN trial also ended before the host saw a request.
Later keyboard-only trials on win11-2 reached host admission and stayed connected for at least 90 seconds with both native QEMU input and CDP.
Stock m5 Ubuntu Chrome reached the same checkpoint with graphics acceleration enabled and disabled.
Room, profile, network and timing differed across trials, so the observations establish which paths worked in those runs and leave Meet's refusal criteria unresolved.

The Windows fingerprint comparison demonstrated a successful join, and the project ultimately adopted the m5 stock Ubuntu Chrome baseline for the Linux sidecar.
The m5 comparison found residual differences between the desktop and sidecar, and the production validation followed a host-admitted guest through a recording upload and ready transcript.
Use host-visible requests, host admission, sustained connection and the final recording as separate checkpoints when diagnosing a regression.
See the [Windows comparison](../troubleshooting/2026-12-02-windows-chrome-match.md) and the [m5 comparison and rollout](../troubleshooting/2026-12-02-m5-linux-chrome-match.md).

## Teams and Zoom

[PR #20](https://github.com/ibreakshit/meeting-bot/pull/20) moved both web join paths to keyboard controls.
In Teams, reaching the camera control and keeping the microphone muted required handling the actual prejoin focus order.
A lobby could already contain a leave control, so the worker had to wait for admission evidence before starting capture.
Teams used the worker-local browser for X11 recording.

Zoom web media permissions had to apply to the web client origin, the microphone had to be muted before recording, and a passive CAPTCHA badge had to be distinguished from an active challenge.
In the release tests, hosts admitted both bots with zero pointer events, Teams had its camera and microphone off, and Zoom reported zero outbound audio packets and bytes.
The tests used throwaway meetings.
See [speaker naming](speaker-naming.md) for the separate test of speaking indicators after admission.
