# Meeting bot joining late or not at all (2026-11-22 to 2026-11-29)

Investigation date: 2026-11-29.
Scope: read-only on production (uvm).
All times are KST unless marked Z.

> Follow-up on 2026-11-29. A fresh production profile also hit the rejection page. Off production, a fresh standalone sidecar and an isolated Compose replica both hit the same page in the original test room. Both used the same image, startup environment, fonts, user agent, display size and public IPv4 egress, with WebGL2 unavailable. On copies of the two flagged profiles, a fresh CDP context hit the rejection page within two seconds in each case. One reused context reached the guest chooser. The trigger remains undetermined. The context change is on hold while fail-fast detection, failure diagnostics and redispatch after rescheduling proceed.
>
> Meeting names, calendar identifiers and the Meet code are redacted in this copy.

## Summary

In the last 7 days the bot was due at 11 Google Meet slots (9 distinct meetings, two of which were rescheduled).
It joined 0 on time, 3 late (about 2, 6 and 9.5 minutes) and missed 8.

There are two root causes and one contributing gap:

1. **Google Meet blocks the sidecar Chrome profiles** ("You can't join this video call").
   The block is tied to the persistent sidecar profiles, which the worker reuses for every job.
   I reproduced it: a copy of either production profile is blocked on page load, while a fresh profile gets the normal guest page.
   The worker does not recognise the block page, so each blocked attempt burns about 2 to 2.5 minutes, and three blocked attempts end the job after about 9.5 minutes.
2. **The scheduler never re-dispatches a recurring meeting rescheduled after a failed attempt.**
   The instance identity is keyed on the original start time, and a failed dispatch blocks that identity forever.
   On 2026-11-27 this dropped two meetings (11:00 and 11:30) without any dispatch.
3. Contributing: failure evidence is thrown away.
   Debug screenshots are a no-op because workers run `NODE_ENV=development`, worker logs are lost when containers are recreated, and the "controls missing" path logs no URL or page text.

The 2026-11-27 worker deploy (`1636f0e`) is **not** the cause.
Calendar sync and OAuth token refresh are **healthy**.

## Timeline (bot-eligible meetings, 2026-11-22 to 2026-11-29)

Join time for completed jobs is derived from the ledger: encoding start minus recording duration (recording starts on admission, `GoogleMeetBot.ts:532-539`), cross-checked against in-call WebRTC errors in the sidecar logs.

| # | Scheduled | Meeting | Worker | Bot joined | Outcome | Class |
|---|-----------|---------|--------|------------|---------|-------|
| 1 | 11-24 11:00 | Recurring meeting A | 2 | never | 3 attempts (11:00:05, 11:02:40, 11:05:44), failed 11:07:14, join-button timeout | Missed (Meet block) |
| 2 | 11-24 11:30 | Recurring meeting B | 2 | never | 3 attempts, failed 11:37:15, join-button timeout | Missed (Meet block) |
| 3 | 11-24 13:30 | Recurring meeting C | 1 | never | 3 attempts, failed 13:39:30, join-button timeout | Missed (Meet block) |
| 4 | 11-24 14:00 | Recurring meeting D | 1, then 2 | ~14:09:27 | Bot on worker 1 failed 3 attempts (14:07:24); a second bot was dispatched at 14:04:30 after a series split (see below) and joined on its third attempt | Late ~9.5 min |
| 5 | 11-24 14:30 | Recurring meeting E | 1 | ~14:36:09 | Attempts 1 and 2 blocked (14:30:05, 14:32:39), third knocked and was admitted | Late ~6 min |
| 6 | 11-25 11:00 | Recurring meeting F | 1 | never | Knocked, nobody admitted for 10 min, failed 11:14:11 | Missed (meeting moved to 11-27) |
| 7 | 11-25 11:30 | Recurring meeting G | 1 | never | Knocked, nobody admitted for 10 min, failed 11:42:59 | Missed (meeting moved to 11-27) |
| 8 | 11-26 15:00 | Recurring meeting H | 2 | ~15:02:14 | Attempt 1 blocked (15:00:11), attempt 2 admitted | Late ~2 min (Meet's own recording shows the call started 14:50) |
| 9 | 11-27 11:00 | meeting F (moved from 11-25) | - | never | **No dispatch created** | Missed (scheduler identity) |
| 10 | 11-27 11:30 | meeting G (moved from 11-25) | - | never | **No dispatch created** | Missed (scheduler identity) |
| 11 | 11-27 14:00 | Recurring meeting I (moved from 11-26) | 2 | never | 3 attempts blocked, failed 14:09:33 | Missed (Meet block) |

Not scheduled, by design: "Unconfirmed external call" 11-23 16:00 (owner RSVP `needsAction`, organiser is someone else, so the decision is `unconfirmed`).
Lunch, dinner and all-day events have no join link.
The Personal calendar had no events in the window.
No Zoom or Teams meetings were due in the window.

Longer trend from the ledger (54 dispatches since 2026-11-02): from 11-17 onward, 13 of 17 Google Meet dispatches failed, almost all with the same "join button never appears" signature.
Before 11-17 most Meet failures were 10-minute lobby timeouts.

## Path trace and where time is lost

Calendar event -> scheduler poll -> dispatch -> worker pickup -> browser -> joined.

- **Calendar to dispatch: healthy.**
  Every eligible meeting was pushed at T-120s (+0 to 9s), matching `SCHEDULER_JOIN_LEAD_SECONDS=120`.
  Both watched calendars polled successfully at 2026-11-29 22:13, `needsReconnect=false` on both accounts, no `lastError`.
  The "calendar unavailable" annotation on every record appears at meeting end, when the event leaves the poll window, so it is not a fault.
- **Dispatch to pickup: healthy.**
  The worker log shows pickup at the push second (`Processing Redis message` at 13:58:00 for the 14:00 meeting), and the scheduler observed `picked_up` 10s later.
  No queue backlog: at most one meeting at a time, and both processing lists are empty now.
- **Pickup to browser: healthy.**
  `connectOverCDP` succeeds in under 100 ms, and the sidecars are healthy.
- **Browser to joined: this is where the time goes.**
  Worker 2's log for the 11-27 14:00 job (`correlationId 9da25777...`), the only job whose worker log survived:
  - 04:58:00Z navigate; 04:58:15Z `Continue without microphone and camera button is probably missing` (no guest controls within 15s).
  - 04:58:30Z and 04:59:00Z pre-join retries; at 04:59:16Z `Typing the guest name...`.
    The only text box at that point is the "Enter a code" box on `workspace.google.com/products/meet/`, because Meet had already sent the tab home.
  - 05:00:05Z join button not found after 3 tries; `Page has closed! https://workspace.google.com/products/meet/`.
    The attempt is retried after a 30s sleep (`JobStore.ts:76-83`).
  - Attempt 2 is identical (05:00:35Z to 05:02:40Z), followed by a 60s sleep.
  - Attempt 3: `Clicking Continue as guest...` after 1.4s, `Clicked Google Meet join button` at 05:03:47Z.
    At 05:04:49Z (62s later) `redirected away from the meeting while waiting for admission`, currentUrl `https://workspace.google.com/products/meet/`.
    The inner retry knocks again and is redirected again 62s later; the third inner retry is blocked on page load.
  - 05:09:33Z `Bot has permanently failed`.

The 62s gaps match Meet's block page, which shows a 60-second "Returning to home screen" countdown and then goes to `workspace.google.com/products/meet/` for signed-out users.
The ledger attempt timestamps for rows 1 to 3, 5, 8 and 11 have the same 2.5 to 3 minute cadence.
The sidecar logs agree: blocked attempts produce no WebRTC (`BUNDLE`) lines at all, and successful or knocking attempts do.

## Root cause 1: Meet anti-bot block, sticky per sidecar profile

Evidence:

- Reproduction (read-only copies, throwaway containers, cleaned up afterwards):
  - A fresh `meeting-bot-chrome:local` container opened a test Meet and showed the normal guest page ("Continue as guest") at 5s, still there at 110s.
    The page loads an invisible reCAPTCHA Enterprise frame and says "System info will be sent to confirm you're not a bot".
    ![fresh profile](assets/2026-11-29-fresh-profile-guest-page.png)
  - The same image with a copy of `meeting-bot_chrome-2-profile` showed **"You can't join this video call"** at 5s, then went to `workspace.google.com/products/meet/` before 75s.
    A copy of `meeting-bot_chrome-1-profile` showed the same block at 10s.
    ![production profile](assets/2026-11-29-prod-profile-blocked.png)
- The worker reuses the sidecar's persistent default context on purpose: `src/lib/chromium.ts:219-229` (`browser.contexts()[0]`, "preserving its cookies and storage across meeting jobs").
  Both sidecar profiles are anonymous (no `account_info`) and have accumulated Meet/Google state since early November.
- Both workers and both sidecars fail the same way (worker 1: rows 3 and 4; worker 2: rows 1, 2 and 11), so this is not specific to one container.
- The block is intermittent: some attempts get through (rows 4, 5 and 8), so lateness depends on which attempt passes.
  Attempt 3 on 11-27 passed the page-load check but was blocked 62s after "Ask to join", so Meet also checks at knock time.
- The sidecars log `WebGL2 blocklisted` on every page load (no GPU, `--no-sandbox`, Xvfb).
  This is a likely bot signal, but it appears on both blocked and successful attempts, so it does not explain the stickiness on its own.

Why it costs minutes instead of seconds: the bot has no check for the block page.
`waitForPreJoinReady` waits 15s (`src/bots/GoogleMeetBot.ts:123-139`), the catch logs only "probably missing", pre-join is retried 3 x 15s (`:214-224`), the guest name is typed into whatever text box is visible (`:226-229`), and the join click is retried 3 x 15s (`:234-251`).
After that, `JobStore` sleeps 30s and then 60s between whole-job retries (`src/lib/JobStore.ts:76-83`).

## Root cause 2: rescheduled occurrence blocked by its failed dispatch

- `instanceKey` builds a recurring occurrence's identity from `originalStartTime` (`src/scheduler/group.ts:8-16`), so moving an occurrence to another day keeps the same key.
- `blocksDispatch` treats every dispatch except "removed before pickup" as blocking, including `failed` ones (`src/scheduler/planner.ts:3-5`).
  The `due` loop only enqueues when nothing blocking shares the identity (`planner.ts:78-81`).
  The Redis enqueue script enforces the same rule (`nonblocking`, `src/scheduler/queue.ts:43-45`, used at `:113`).
- Evidence: the 11-25 11:00 dispatch `6eb267cb` owns `recurring:[["uid","redacted-calendar-uid"],"instant:1795572000000"]` (2026-11-25T02:00Z) in `scheduler:instances`.
  Google Calendar now has that same occurrence (`<redacted-event-id>_20261125T020000Z`, `originalStartTime` 11-25 11:00) at **11-27 11:00**, last updated 11-27 10:50.
  The meeting G occurrence (`<redacted-event-id>_20261124T020000Z`) is the same case, owned by `f4a3db2f`.
  The ledger has no dispatch for either 11-27 slot.
- The deployed scheduler source (`/home/ibreakshit/orca/releases/meeting-bot/meeting-processing-20261105`) has identical `planner.ts` and `group.ts` to `HEAD`.

Related, lower priority: when a recurring series is split ("this and following" edit), the new UID is a new identity.
On 11-24 at 14:04:30 this dispatched a second bot (`52237c9d`, worker 2) into the room for meeting D while the first (`188bbc25`, worker 1) was still retrying.
This time the second bot was the one that joined, but the same path can put two bots in one room.

## Contributing: evidence is not kept

- `uploadDebugImage` returns immediately when `NODE_ENV === 'development'` (`src/services/bugService.ts:35-37`), and both workers run `NODE_ENV=development`.
  Every `text-input-field-wait`, `ask-to-join-button-click` and `google-meet-redirected-away` screenshot was dropped.
- Worker logs before the 2026-11-27 recreate are gone (the containers were replaced).
  Only the 11-27 job has a worker log; earlier jobs rely on the ledger and the sidecar logs.
- The catch at `GoogleMeetBot.ts:136-139` logs neither the URL nor the page text, so the block page looks like a missing button.

## Ruled out

- **Deploy `1636f0e` (2026-11-27 00:24):** it changes only `start.sh` (PulseAudio/Xvfb startup) and adds a test script.
  The one meeting after it (11-27 14:00) failed with the same signature as four meetings before it (11-24), and the 11-20 failures predate it too.
  Worker 2 restarted three times within 30s during the 00:23 rollout (likely the restart test), with no meeting running.
- **Dashboard OAuth change / calendar sync:** both accounts are connected, polls succeed every ~60s, all eligible meetings were dispatched on time.
- **Scheduler drift and queue backlog:** pushes at T-120s, pickup at once, empty queues.
- **Host reboots:** 2026-11-25 22:13 and 2026-11-27 00:04 (journal boots), both outside meeting hours.
- **Time of day and platform:** failures span 11:00 to 15:00, and every due meeting in the window was Google Meet.

## Unknowns and logging that would settle them

- Whether a fresh context per job is enough, or whether Meet's knock-time check still blocks a fresh context often (11-27 attempt 3 suggests it sometimes does).
  The fix below must be verified with live meetings before it is called done.
- What first flagged the profiles (no screenshots survive).
- Logging to add: on any pre-join or lobby failure, log `page.url()` and the first 300 characters of `document.body.innerText`.
  Also save the screenshot to the worker's `debug-videos` volume when `NODE_ENV=development`.

## Proposed fix plan (not implemented)

1. **Worker, root cause 1 (smallest change):** for Google over CDP, create a fresh `browser.newContext(contextOptions)` per job instead of reusing `browser.contexts()[0]` (`src/lib/chromium.ts:219-229`).
   Close that context, not only the page, in the external-context cleanup paths (`src/lib/chromium.ts:17-26`, `src/bots/GoogleMeetBot.ts:71-78`, `:525-526`, `:1276`).
   playwright-extra binds plugins to contexts it creates, so the 8e2f10a workaround is not needed on this path.
   Keep the reused profile for Zoom/Teams unless they show the same problem.
2. **Worker, fail fast:** in `waitForPreJoinReady` and the lobby poll, check for "You can't join this video call".
   When it appears, end the attempt at once with a distinct error and log URL plus body text, so the next attempt starts in seconds with a new context instead of after ~2.5 minutes.
3. **Scheduler, root cause 2:** treat a dispatch with `outcome.status === 'failed'` as non-blocking when the occurrence's current start differs from the dispatch's `scheduledStart`.
   This must be mirrored in `blocksDispatch` (`planner.ts:3-5`, which then needs the group or start), and in the Lua `nonblocking` (`queue.ts:43-45`, comparing with `candidate.scheduledStart`).
   Add a planner test and a queue test: failed dispatch, occurrence moved, new dispatch at the new T-120s; and failed dispatch, occurrence not moved, still blocked.
4. **Observability:** the logging above.
5. **If 1 and 2 are not enough:** join as a dedicated signed-in Google account, or give the sidecar real WebGL (the 2026-11-19 notes say host Chrome on the AMD GPU passed where the sidecar did not).

Operational stopgap, owner's call, not done: recreating the two `chrome-N-profile` volumes would restore fresh-profile behaviour until the profiles are flagged again.

### Verification

- Pre-deploy, off production: run a throwaway sidecar from `meeting-bot-chrome:local` with a **copy** of a production profile (the reproduction above), plus the new worker image pointed at it.
  Use the dashboard's manual invite on a test Meet hosted by the owner.
  Expect the guest page, a knock, admission and a recording, five times in a row on each profile copy.
  With fix 2 alone on the old code path, the block must be logged and the attempt ended within ~10s.
- Scheduler: create a recurring test event and let one occurrence fail (for example, deny the bot).
  Then move that occurrence to later the same day and confirm a new dispatch appears at the new T-120s, with only one bot in the room.
- Post-deploy: for the next five real Meet meetings, check in the ledger and sidecar logs that the bot knocks before T+30s and that no attempt ends on `workspace.google.com`.

## Data sources

- Redis (read-only): `jobs:meetbot:list:scheduler:dispatches` (54 records), `:instances`, `:evidence`; queue lengths.
- `docker logs` for the scheduler, both workers, both sidecars and Redis (since 2026-11-19); `journalctl --list-boots`.
- Scheduler state `/data/scheduler-state.json` (accounts, calendar health, overrides; secrets not printed).
- Google Calendar (owner's connector) events for both connected accounts, 2026-11-22 to 2026-11-29.
- Deployment record `/home/ibreakshit/orca/releases/meeting-bot/worker-restart-1636f0e-20261127/.deployment/deployment.txt`.
