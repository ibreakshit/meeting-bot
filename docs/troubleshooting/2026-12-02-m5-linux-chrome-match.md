# Bot Chrome matched to m5's stock Ubuntu Chrome

## Outcome

The bot's Chrome sidecar is now stock Google Chrome for Linux on the same Ubuntu desktop stack as m5, set up the way m5's reference Chrome ran when Meet admitted it with hardware acceleration off.
The Windows identity is gone: no user agent, client hint, platform, WebGL, font or network overrides remain.
On the fingerprint page, 289 of 297 values match m5's GPU-off run, up from 214 of 536 for the production sidecar it replaces.
The 8 values that still differ are window geometry and measurement order, listed below.
In a new Meet hosted on the Mac mini, the off-production bot was admitted on its first try, was still in at 90 seconds, and left when the host ended the room.
The images then went to both production workers, and the production bot, invited through the dashboard, was admitted on its first request, recorded the meeting and uploaded it.

## What changed

- `Dockerfile.chrome-cdp` builds on Ubuntu 26.04 with m5's Chrome build (158.0.8127.107), m5's font packages and fontconfig rules (`language-selector-common`), mutter, the desktop portal, D-Bus, PulseAudio, the `en_US.UTF-8` locale and the Asia/Seoul time zone.
- `docker/chrome-cdp/gsettings.override` sets m5's GNOME appearance: dark colour scheme, Yaru-dark, m5's interface fonts, font rendering, Korean keyboard layout and window buttons.
  Chrome reads the dark preference from the desktop portal, the same way it does on m5.
- `scripts/start-chrome-cdp.sh` ran a headless GNOME (mutter) Wayland session on one 1920x1080 monitor for this comparison and started Chrome with `--ozone-platform=wayland` and `--disable-gpu`, with a fresh empty profile on every start.
  The current default is a 2560x1440 monitor with Chrome maximized so Meet leaves more room for participant tiles when People is open.
  The session, its bus, its compositor and the virtual mouse are each required: if any of them stops, the sidecar stops so Docker can restart it.
- `docker/chrome-cdp/virtual-pointer.py` opens a mutter remote-desktop session, which gives the session a mouse and keyboard as m5 has, so pages see `(pointer: fine)` and `(hover: hover)`.
  It parks the pointer at the bottom-right corner, outside Chrome's window, and never moves it; the bot still joins by keyboard with zero pointer events.
- `docker/chrome-cdp/sysinfo-shim.c` now only reports m5's 32 CPU threads to Chrome; memory is native (the host's 46 GB gives the same `deviceMemory` of 32 and the same JavaScript heap limit as m5).
- `windows-identity.py`, the Windows WebGL profile, the Windows font metrics script, the Windows preferences file and the sidecar's Windows network settings (`ip_default_ttl`, `tcp_timestamps`) are removed.
- `src/lib/chromium.ts` opens the Google context with `colorScheme`, `reducedMotion` and `forcedColors` set to `null`.
  Playwright otherwise emulates a light colour scheme in every new context, so Meet saw light mode although Chrome itself was dark.
  `src/lib/chromium.test.ts` covers this; it failed before the fix.

## Fingerprint

Target: m5's own Chrome 158.0.8127.107 with `--disable-gpu`, a fresh profile, and the probe as the first navigation, which Meet admitted by keyboard and kept in the call past 90 seconds.
Both sides were measured with `scripts/testing/fingerprint/`, the bot through the sidecar as the worker opens it.
Runs on fresh sidecars gave the same values.

| Value | Production sidecar | Bot after | m5, GPU off |
| --- | --- | --- | --- |
| `navigator.platform`, client hint platform | Win32, Windows 19.0.0 | Linux x86_64, Linux | Linux x86_64, Linux |
| Languages, locale | ko-KR, ko, en-US, en; ko | en-US, en; en-US | en-US, en; en-US |
| Time zone | Asia/Seoul | Asia/Seoul | Asia/Seoul |
| CPU threads, device memory | 4, 8 | 32, 32 | 32, 32 |
| Screen, available screen | 1853x943, 1853x895 | 1920x1080, 1920x1080 | 1920x1080, 1920x1080 |
| Window outer size, inner width | 1853x895, 1853 | 945x1060, 921 | 945x1060, 921 |
| WebGL | SwiftShader, reported as Direct3D 11 | unavailable | unavailable |
| Fonts | win11-2's Windows fonts | Ubuntu's fonts and fontconfig rules | same |
| Canvas text hash | `3bf1953f702ce508` | `3201bff1bfc3d3fc` | `3201bff1bfc3d3fc` |
| Colour scheme, pointer, hover | light, fine, hover | dark, fine, hover | dark, fine, hover |
| Media devices | microphone and speaker | speaker only | speaker only |
| Do Not Track | unset | unset | unset |

Full outputs: [m5, GPU off](assets/2026-12-02-m5-linux-chrome-match/m5-nogpu.json) with its [navigator inventory](assets/2026-12-02-m5-linux-chrome-match/m5-nogpu-navigator-inventory.json) and [chrome://gpu](assets/2026-12-02-m5-linux-chrome-match/m5-nogpu-chrome-gpu.txt), [bot after](assets/2026-12-02-m5-linux-chrome-match/bot-after.json), [production sidecar before](assets/2026-12-02-m5-linux-chrome-match/bot-before.json), [m5 with GPU](assets/2026-12-02-m5-linux-chrome-match/m5-gpu.json), and the [side-by-side table](assets/2026-12-02-m5-linux-chrome-match/side-by-side.md).
The bot measures fewer values than the production sidecar (297 against 536) because WebGL is off on both sides, so its parameters are not read.

### What still differs

- `innerHeight` is 945 on the bot and 948 on m5, and the viewport height and both `Sec-CH-Viewport-Height` headers follow it.
  The outer window is the same 945x1060 on both, so Chrome's toolbar is 3 px taller in the sidecar; the cause was not found.
- `screenX` and `screenY` are 0 on the bot and 10 on m5.
  Under Wayland, Chrome reports its own initial 10,10 position until the compositor's first configure and 0,0 afterwards; m5's probe read it before that.
- `history.length` is 2 on the bot and 1 on m5, and `document.hasFocus()` is true on the bot and false on m5.
  Both come from how the probe was opened: the bot's page is created by Playwright, which also emulates focus, while m5's probe was the window's first URL.
- Not visible to pages: inside the container, fontconfig lists 14 legacy Ubuntu font aliases that its own `71-ubuntulegacy.conf` rule hides on m5, although the configuration files are identical.
  The font lists and the canvas text hash match m5, so pages cannot see the difference.

### Earlier target: m5 with its GPU

Before m5 was re-measured with hardware acceleration off, the target was m5's normal run with its GPU ([m5-gpu.json](assets/2026-12-02-m5-linux-chrome-match/m5-gpu.json)).
With Mesa's llvmpipe and the GPU blocklist ignored, about 505 of 540 values matched.
The rest were WebGL's renderer string and limits, the WebGL and canvas image hashes, and network round-trip time, which a software renderer in a container cannot match honestly.
The GPU-off target removes those, and the sidecar now runs as m5 did there: software rendering and compositing, and no WebGL.

## Live test off production

A throwaway sidecar and worker from the release images ran on their own Docker network, outside the production containers, with Redis disabled and uploads pointed at an unreachable endpoint.
The Mac mini hosted a new instant Meet (`koz-ohqv-hce`) in the owner's signed-in Chrome, with the default Trusted access that lets link holders ask to join.
Mac input used Peekaboo with curved, human-profile movement; no credentials were entered on any machine.
A read-only scheduler check before the try found nothing due within 30 minutes and both production workers idle.

| KST | Step | Screenshots |
| --- | --- | --- |
| 18:39:49 | The worker opened Meet in the sidecar. | [Load](assets/2026-12-02-m5-linux-chrome-match/live-guest-load.png) |
| 18:39:53 | Guest name and Ask to join by keyboard on the first attempt; waiting as "Jiho's Assistant" two seconds later. | [Guest waiting](assets/2026-12-02-m5-linux-chrome-match/live-guest-waiting.png) · [Host request](assets/2026-12-02-m5-linux-chrome-match/live-host-request.png) · [Waiting list](assets/2026-12-02-m5-linux-chrome-match/live-host-waiting-list.png) |
| 18:40:26 | The host admitted it; recording started at 18:40:31 with zero pointer events. | [Guest joined](assets/2026-12-02-m5-linux-chrome-match/live-guest-joined.png) · [Host joined](assets/2026-12-02-m5-linux-chrome-match/live-host-joined.png) |
| 18:41:59 | Still in the call, two participants. | [Guest at 90 seconds](assets/2026-12-02-m5-linux-chrome-match/live-guest-90-seconds.png) · [Host at 90 seconds](assets/2026-12-02-m5-linux-chrome-match/live-host-90-seconds.png) |
| 18:43:47 | The host ended the meeting for everyone; the bot saw the page change four seconds later, stopped the 200-second recording and left. | [Room ended](assets/2026-12-02-m5-linux-chrome-match/live-host-room-ended.png) |

Host screenshots are cropped to the Meet window, with the card showing the signed-in account covered.

## Production

Both production sidecar and worker pairs moved to these images on 2026-12-02 between 18:44:58 and 18:45:36 KST, one pair at a time, each only after a check that both workers were idle, the queues were empty and nothing was due.
Their environment, mounts, command and networks matched the running containers by name and hash; only the images changed, which also dropped the Windows network settings and added the image's `LANG` and `TZ`.
The scheduler, Redis, object storage and the sidecars' profile volumes were left alone, and the Windows images are kept for rollback.

One live test then used the dashboard's Invite bot dialog with a new Meet (`ufm-vcht-oip`) hosted on the Mac mini, under the same rules as above.
The Mac has no microphone, so the host presented a Chrome tab playing a 22-second synthesized English speech clip, with tab audio shared, to give the recording speech to transcribe.

| KST | Step | Screenshots |
| --- | --- | --- |
| 18:47:21 | The dashboard queued the link and worker 2 took it the same second. | [Invite](assets/2026-12-02-m5-linux-chrome-match/prod-dashboard-invite.png) · [Queued](assets/2026-12-02-m5-linux-chrome-match/prod-dashboard-queued.png) |
| 18:47:25 | The bot asked to join by keyboard on its first attempt and waited as "Jiho's Assistant". | [Guest waiting](assets/2026-12-02-m5-linux-chrome-match/prod-guest-waiting.png) · [Host request](assets/2026-12-02-m5-linux-chrome-match/prod-host-request.png) · [Waiting list](assets/2026-12-02-m5-linux-chrome-match/prod-host-waiting-list.png) |
| 18:47:59 | The host admitted it; the worker logged zero pointer events. | [Guest joined](assets/2026-12-02-m5-linux-chrome-match/prod-guest-joined.png) · [Host joined](assets/2026-12-02-m5-linux-chrome-match/prod-host-joined.png) |
| 18:49:31 | Still in the call, two participants. | [Guest at 90 seconds](assets/2026-12-02-m5-linux-chrome-match/prod-guest-90-seconds.png) · [Host at 90 seconds](assets/2026-12-02-m5-linux-chrome-match/prod-host-90-seconds.png) |
| 18:51:33 | The host played the speech clip twice into the call through the presented tab. | [Host presenting](assets/2026-12-02-m5-linux-chrome-match/prod-host-presenting-speech.png) · [Guest view](assets/2026-12-02-m5-linux-chrome-match/prod-guest-speech.png) |
| 18:53:03 | The host ended the meeting for everyone; the bot stopped the 310-second recording and left ten seconds later. | [Room ended](assets/2026-12-02-m5-linux-chrome-match/prod-host-room-ended.png) |
| 19:00:22 | The worker compressed and uploaded the recording, pushed the completion to Redis and delivered the webhook; the dashboard's history showed "Recording uploaded". Both queues were empty afterwards. | [Recording uploaded](assets/2026-12-02-m5-linux-chrome-match/prod-dashboard-recording-uploaded.png) |
| 19:01:18 | The dashboard showed video ready, transcription complete and correction complete, and the transcript reads both plays of the clip word for word, starting at 03:30. | [Transcription ready](assets/2026-12-02-m5-linux-chrome-match/prod-dashboard-transcription-ready.png) · [Transcript text](assets/2026-12-02-m5-linux-chrome-match/prod-dashboard-transcript-text.png) |

Compression took about as long as the recording (seven minutes from the end of the meeting to the upload); that step is unchanged and is recorded in [known issues](known-issues.md).

## Verification

- Lint and TypeScript passed.
- 172 scheduler and transcription tests passed on the host.
- 3 sidecar container tests passed against the release image, including pages, frames, workers and a service worker reporting m5's Linux Chrome, the dark appearance and mouse media queries, no WebGL, and the sidecar stopping when its compositor or virtual mouse stops.
- 57 browser and media tests passed in the release worker image, including the keyboard joins with zero pointer events and the new colour scheme test.
