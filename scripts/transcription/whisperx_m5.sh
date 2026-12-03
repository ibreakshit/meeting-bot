#!/usr/bin/env bash
# TRANSCRIPTION_PYTHON adapter for the existing WhisperX runner invocation.
set -euo pipefail
umask 077

runner=${1:?WhisperX runner required}
stage=${2:?WhisperX stage required}
[[ ${runner##*/} == whisperx_runner.py ]]
runner=$(realpath -e -- "$runner")
shift 2

segments=
diarization=
context=
case "$stage" in
  transcribe) ;;
  realign)
    [[ $# -ge 8 && $1 == --segments && $3 == --diarization ]]
    segments=$(realpath -e -- "$2")
    diarization=$(realpath -e -- "$4")
    shift 4
    ;;
  *) exit 2 ;;
esac
if [[ ${1:-} == --meeting-context ]]; then
  context=$(realpath -e -- "$2")
  shift 2
fi
[[ $# == 4 && $1 == --audio && $3 == --output-dir ]]
audio=$(realpath -e -- "$2")
output=$4

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
ln -s -- "$audio" "$scratch/recording"
ln -s -- "$runner" "$scratch/whisperx_runner.py"
inputs=(recording whisperx_runner.py)
outputs=(transcript.json display.json transcript.txt transcript.srt transcript.vtt diarization.json result.json)
if [[ -n $context ]]; then
  ln -s -- "$context" "$scratch/meeting-input.json"
  inputs+=(meeting-input.json)
  if [[ $stage == transcribe ]]; then outputs+=(meeting-context.json); fi
fi
if [[ $stage == realign ]]; then
  ln -s -- "$segments" "$scratch/segments.json"
  ln -s -- "$diarization" "$scratch/diarization.json"
  inputs+=(segments.json diarization.json)
fi

# Send only stage inputs over the existing authenticated m5 SSH route.
# Reserve stdout for the output archive and return diagnostics on stderr.
remote_script='
set -eu
umask 077
runtime=$HOME/.local/opt/meeting-bot-transcription
scratch=$(mktemp -d)
trap "rm -rf -- \"$scratch\"" EXIT
cd "$scratch"
tar -xf -
venv=$runtime/whisperx/.venv
export PATH="$venv/bin:$runtime/nemo-speech-0.3.0-vulkan/bin:$PATH"
export PYTHONPATH="$runtime/whisperx"
export LD_LIBRARY_PATH="$venv/lib/python3.13/site-packages/av.libs:$venv/lib/ffmpeg"
export NEMO_SPEECH_MODEL_DIR="$runtime/models/nemotron-diarization"
export CRISPASR_CACHE_DIR="$runtime/models/forced-alignment"
export WHISPER_CPP_URL=http://127.0.0.1:8090
if [ "$1" = realign ]; then
  set -- realign --segments segments.json --diarization diarization.json
fi
if [ -f meeting-input.json ]; then set -- "$@" --meeting-context meeting-input.json; fi
timeout --kill-after=3s 3600s "$venv/bin/python" whisperx_runner.py "$@" --audio recording --output-dir output >&2
set -- transcript.json display.json transcript.txt transcript.srt transcript.vtt diarization.json result.json
if [ -f output/meeting-context.json ]; then set -- "$@" meeting-context.json; fi
tar -cf - -C output "$@"
'

tar -chf - -C "$scratch" "${inputs[@]}" |
  /usr/bin/ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 \
    -o ServerAliveInterval=20 -o ServerAliveCountMax=3 m5 \
    "bash -c '$remote_script' bash $stage" >"$scratch/result.tar"

mkdir -p -- "$output"
tar -xf "$scratch/result.tar" -C "$output" --no-same-owner --no-same-permissions \
  "${outputs[@]}"
