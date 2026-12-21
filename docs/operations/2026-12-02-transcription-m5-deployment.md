# Transcription recovery on m5

This record describes the December 2 SSH-based recovery.
The December 19 [leased-worker cutover](../analysis/transcription-m5.md#from-the-ssh-bridge-to-leased-jobs) replaced that production path.

## Failure and repair

The November 4 release (`transcription-15e8c95-20261104T120631Z`) ran `whisperx_runner.py` from the transcription user service. The archived m6 service enablement and release configuration place the pre-migration NeMo VAD, diarization, and CrispASR alignment on m6, where the transcription service ran. WhisperX called whisper.cpp over HTTP. The November 20 migration moved the service to uvm and excluded `Workspace/ai/runtimes/nemo-speech-0.3.0-vulkan/`. The existing `m5-inference-bridge` forwarded Whisper and Gemma to m5. The Python runner still initialized VAD on uvm, where the missing executable stopped it before the first Whisper request.

m5 now has a private runtime at `~/.local/opt/meeting-bot-transcription`. It uses the deployed WhisperX fork at `eeb17beef108f19e077a03e4cb1fbcc7750c9ab4`, its Python 3.13 environment and cached models, CrispASR `0.8.49+vulkan`, and [NeMo-Speech.cpp 0.3.0](https://github.com/NVIDIA/NeMo-Speech.cpp/releases/tag/v0.3.0). The upstream x86-64 Vulkan archive passed its published SHA-256 check (`2a8b2ca4610b6ea5d659ba10794526f6e5a77fb1623d52c35272a9fd1f74abac`). The m5 runner is a copy of the live release's `scripts/transcription/whisperx_runner.py`.

uvm's `95-whisperx-m5.conf` originally set `TRANSCRIPTION_PYTHON` to the installed `whisperx_m5.sh` adapter. The adapter in the meeting context release stages the release's runner, the recording, and optional prompt context via the existing pinned SSH route. Realignment also stages segment and diarization JSON. m5 uses the same installed WhisperX, loopback Whisper endpoint, and Vulkan runtime. The production service on uvm owns queue processing, RustFS downloads and uploads, and Gemma requests.

## Verification

- The old live-release runner exited 1 in isolation with the missing NeMo executable error on recording `a440f617cd86`. Through the adapter, an isolated replay of the same recording exited 0 in 176 seconds with 381 Korean text segments and 429 diarization intervals. NeMo opened `/dev/dri/renderD128` on m5. Korean word alignment remains unavailable with the installed model cache, so this recording has segment timestamps.
- After restarting the transcription service, one new production run of the same recording reached `originalState: ready` on attempt 1. The recording SHA-256 matched the isolated replay, and the live service published a 381-segment Korean transcript. Its text matched the replay byte for byte. The correction stage also reached `ready`. The original text and display artifacts and the corrected display were read back from RustFS and matched their manifest hashes. The job reused the canonical recording-bound ID and the previous failed manifest was saved in the live release’s private `.deployment/transcription-m5-20261202` directory.
- An English realignment smoke test produced 17 timed words with speaker labels and no fallback warning.
- The live-release and branch transcription suites passed 48 and 49 tests respectively. The branch TypeScript build, 10 runner unit tests, and `bash -n` also passed.
- Four failed originals since November 24 matched eligible scheduler records and still had readable RustFS object metadata. The production verification used only `a440f617cd86`. The other three jobs await the owner's decision.

## Rollback

After any in-flight transcription finishes, run on uvm to restore the previous transcription service environment:

```sh
rm -- "$HOME/.config/systemd/user/meeting-bot-transcription.service.d/95-whisperx-m5.conf"
systemctl --user daemon-reload
systemctl --user restart meeting-bot-transcription
```

This returns the service to the prior local runner, which fails VAD on uvm. Previously published artifacts remain in RustFS. When the adapter has no remaining callers, remove its private install and the m5 runtime:

```sh
rm -- "$HOME/.local/opt/meeting-bot-transcription/whisperx_m5.sh"
rmdir -- "$HOME/.local/opt/meeting-bot-transcription"
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes m5 \
  'rm -rf -- "$HOME/.local/opt/meeting-bot-transcription"'
```
