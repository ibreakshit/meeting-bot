# Bot Chrome matched to win11-2

## Outcome

The bot's Chrome sidecar now presents the same Windows Chrome as win11-2, the machine whose Chrome got into Meet twice by keyboard (K1 and D1 in the [join comparison](2026-12-01-meet-join-comparison.md)).
On the fingerprint page, 522 of 540 values match win11-2, up from 194 of 543 for the production sidecar.
Every remaining difference is one Linux cannot produce (listed below).
In a new Meet hosted on the Mac mini, the off-production bot's request reached the host on both tries that got past the pre-join screen, and the host admitted it on try 3.
It was still in the call at the 90-second check, with zero pointer events.
After the fixes those tries found, the images went to both production workers, and the production bot, invited through the dashboard, was admitted on its first request, recorded and uploaded the meeting.

Both the browser identity and the input method changed between the refused runs and this one, so this result does not show which of them Meet reacted to.
win11-2's own Chrome was also refused four times with mouse input and admitted twice with keyboard only, so input alone was enough to change the outcome there.

## What changed

- `Dockerfile.chrome-cdp` builds the sidecar with the Windows fonts copied from win11-2 (a build context outside the repository, since they are licensed with Windows), with DirectWrite line metrics written into each font, and with the Linux fonts and fontconfig aliases removed.
- `scripts/start-chrome-cdp.sh` starts a fresh profile per run with win11-2's screen (1853x943, 48 px taskbar), time zone (Asia/Seoul), languages (ko-KR, ko, en-US, en), 4 CPUs, 8 GB memory, a 48 kHz microphone and speaker, and SwiftShader WebGL.
- `docker/chrome-cdp/windows-identity.py` holds a browser-level DevTools session that pauses every page, frame, worker and service worker before its first script and applies the Windows user agent, client hints, `navigator.platform` and win11-2's WebGL renderer, limits and extensions.
  If it cannot configure a target, the sidecar stops rather than run one as Linux.
- `docker-compose.yml` gives the sidecar Windows' initial IP TTL (128) and turns off TCP timestamps.
- Google jobs now open their own incognito window with plain Playwright, without the stealth plugin or viewport emulation, both of which pages can tell apart from a person's Chrome.
- Two bot fixes the Korean page needed: the guest name is typed again when Meet's microphone prompt takes focus part way, and the call is recognized by its Korean leave button (`통화에서 나가기`), since Korean guests get no People button.

## Fingerprint

`scripts/testing/fingerprint/` holds the probe page, its server, the runners for Windows Chrome over CDP and for the bot, and the comparison script.
Both sides were measured on Chrome 158.0.8127.107 with a fresh profile, the probe being the first navigation.
Two fresh runs on win11-2 agreed on all 540 values, so none of the differences below is run-to-run noise.

| Value | Production sidecar | Bot after | win11-2 |
| --- | --- | --- | --- |
| `navigator.platform` (page and worker) | Linux x86_64 | Win32 | Win32 |
| Client hint platform version | 10.0 | 19.0.0 | 19.0.0 |
| Brands | " Not A;Brand" 99 | Not.A/Brand 24 | Not.A/Brand 24 |
| Full version | 158.0.0.0 | 158.0.8127.107 | 158.0.8127.107 |
| Languages and Accept-Language | en-US, en | ko-KR, ko, en-US, en | ko-KR, ko, en-US, en |
| Time zone | UTC | Asia/Seoul | Asia/Seoul |
| Device memory | 32 | 8 | 8 |
| Screen, available height, inner height | 1280, 720, 720 | 1853, 895, 808 | 1853, 895, 808 |
| WebGL renderer | none | ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11) | same |
| Windows fonts present (of 62 probed) | 3 | 62 | 62 |
| Audio sample rate | 44100 | 48000 | 48000 |
| Media devices | speaker only | microphone and speaker | microphone and speaker |
| Notifications permission | denied | prompt | prompt |

Full outputs: [win11-2](assets/2026-12-02-windows-chrome-match/win11-2.json), [bot after](assets/2026-12-02-windows-chrome-match/bot-after.json), [production sidecar before](assets/2026-12-02-windows-chrome-match/bot-before.json), and the [side-by-side table of all 540 values](assets/2026-12-02-windows-chrome-match/side-by-side.md).

### What Linux cannot match

- Six CSS system colors (ActiveText, ButtonFace, GrayText, Highlight, LinkText, VisitedText) and three system fonts (`menu`, `small-caption`, `status-bar` are 12 px Malgun Gothic on Windows).
  Chrome reads these from the operating system, and pages cannot be given other values.
- Text rasterization: the canvas text hash differs because FreeType and DirectWrite draw glyphs differently, although all font sizes and line heights match.
- WebGL extensions only Direct3D has (`KHR_parallel_shader_compile`, `WEBGL_blend_func_extended`, `EXT_render_snorm`, `EXT_texture_norm16`, `WEBGL_provoking_vertex`) and the rendered WebGL image hash.
  The reported limits are win11-2's, while SwiftShader's real limits are lower (for example a maximum texture size of 8192); a page using textures near the reported limit would fail where Windows would not.
- Network: TCP option order and window scaling remain Linux's.
  TLS and QUIC come from the same Chrome build on both, but were not captured.
- A patched function's stack frames can still differ from a native one in edge cases.

## Live test off production

A throwaway sidecar and worker ran on their own Docker network, outside the production containers, with uploads pointed at an unreachable endpoint.
The Mac mini hosted a new instant Meet (`uye-emqf-szu`) in the owner's signed-in Chrome, with the default Trusted access that lets link holders ask to join.
Mac input used Peekaboo with curved, human-profile movement; no credentials were entered on any machine.
The read-only scheduler check before each try found nothing due within 30 minutes and both production workers idle.

| Try | KST | Result | Screenshots |
| --- | --- | --- | --- |
| 1 | 16:43 | Meet loaded the Korean pre-join page with no refusal. Its microphone prompt opened three seconds after load while the bot was typing its name, and the bot gave up the attempt before asking to join. Fixed in 5618712. | [Prompt over the name field](assets/2026-12-02-windows-chrome-match/try1-guest-prompt-while-typing.png) |
| 2 | 16:46 | The bot asked to join and reached the waiting screen; the host saw "1 guest waiting". The sidecar then stopped, because the identity agent timed out configuring Meet's service worker. Fixed in f81a435. | [Guest waiting](assets/2026-12-02-windows-chrome-match/try2-guest-waiting.png) · [Host request](assets/2026-12-02-windows-chrome-match/try2-host-request.png) |
| 3 | 16:52 | Guest chooser, name and Ask to join by keyboard in four seconds. The host saw the request, admitted "Jiho's Assistant" at 16:52:49, and it was still in the call at 16:54:22. Zero pointer events. The bot did not recognize the Korean call and left when its lobby wait ran out; fixed in e5147bc. The host ended the room for everyone. | [Load](assets/2026-12-02-windows-chrome-match/try3-guest-load.png) · [Guest waiting](assets/2026-12-02-windows-chrome-match/try3-guest-waiting.png) · [Host request](assets/2026-12-02-windows-chrome-match/try3-host-request.png) · [Waiting list](assets/2026-12-02-windows-chrome-match/try3-host-waiting-list.png) · [Guest joined](assets/2026-12-02-windows-chrome-match/try3-guest-joined.png) · [Guest at 90 seconds](assets/2026-12-02-windows-chrome-match/try3-guest-90-seconds.png) · [Host at 90 seconds](assets/2026-12-02-windows-chrome-match/try3-host-90-seconds.png) · [Room ended](assets/2026-12-02-windows-chrome-match/try3-host-room-ended.png) |

Host screenshots are cropped to the Meet window, with the card showing the signed-in account covered.

## Production

Both production sidecar and worker pairs moved to these images on 2026-12-02 at 17:05 KST, one pair at a time, each only after a check that both workers were idle and nothing was due.
Their environment, mounts, command and networks matched the running containers, and only the images and the sidecars' network settings changed.
The scheduler, Redis, object storage and the sidecars' old profile volumes were left alone, and the previous images are kept for rollback.

One live test then used the dashboard's Invite bot dialog with a new Meet (`nkb-bqno-ihq`) hosted on the Mac mini, under the same rules as above.

| KST | Step | Screenshots |
| --- | --- | --- |
| 17:10:13 | The dashboard queued the link and worker 2 took it the same second. | [Invite](assets/2026-12-02-windows-chrome-match/prod-dashboard-invite.png) · [Queued](assets/2026-12-02-windows-chrome-match/prod-dashboard-queued.png) |
| 17:10:17 | The bot asked to join by keyboard on its first attempt and waited as "Jiho's Assistant". | [Guest waiting](assets/2026-12-02-windows-chrome-match/prod-guest-waiting.png) · [Host request](assets/2026-12-02-windows-chrome-match/prod-host-request.png) · [Waiting list](assets/2026-12-02-windows-chrome-match/prod-host-waiting-list.png) |
| 17:11:13 | The host admitted it; recording started two seconds later, with zero pointer events. | [Guest joined](assets/2026-12-02-windows-chrome-match/prod-guest-joined.png) · [Host joined](assets/2026-12-02-windows-chrome-match/prod-host-joined.png) |
| 17:12:47 | Still in the call, two participants. | [Guest at 90 seconds](assets/2026-12-02-windows-chrome-match/prod-guest-90-seconds.png) · [Host at 90 seconds](assets/2026-12-02-windows-chrome-match/prod-host-90-seconds.png) |
| 17:13:19 | The host ended the meeting for everyone; the bot stopped the 130-second recording, uploaded it and reported completion. Both queues were empty afterwards. | [Room ended](assets/2026-12-02-windows-chrome-match/prod-host-room-ended.png) |

The recording's transcript failed, as every transcript has since 2026-11-24; that is the separate transcription service, recorded in [known issues](known-issues.md).

## Verification

- Lint and TypeScript passed.
- 172 scheduler and transcription tests passed on the host.
- 3 sidecar container tests passed, including pages, frames, workers and a service worker reporting Windows from their first script, and the sidecar stopping when the identity agent is killed.
  On the earlier agent the new service worker case failed the way try 2 did.
- 57 browser and media tests passed in the release worker image, including both new Meet regressions, which failed before their fixes, and the keyboard joins with zero pointer events.
