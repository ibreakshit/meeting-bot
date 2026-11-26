#!/bin/bash

export DISPLAY=:99

# Note: Playwright is installed during Docker build as root
# Browsers are in /root/.cache/ms-playwright/ which is readable by nodejs user
echo "✓ Using Playwright browsers from Docker image"

# Set up PulseAudio runtime directory
# For root user (local Docker), use /run/user/0
# For nodejs user (production), use /run/user/1001
USER_ID=$(id -u)
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/${USER_ID}}
echo "Using XDG_RUNTIME_DIR: $XDG_RUNTIME_DIR"

# These daemons belong to this container. An unclean stop can leave their
# runtime files behind even though Docker has killed the original processes.
pulse_runtime_dir=${PULSE_RUNTIME_PATH:-"$XDG_RUNTIME_DIR/pulse"}
if ! mkdir -p "$XDG_RUNTIME_DIR" || ! chmod 700 "$XDG_RUNTIME_DIR" ||
   ! rm -f -- "$pulse_runtime_dir/pid" "$pulse_runtime_dir/native"; then
    echo "ERROR: Cannot prepare PulseAudio runtime directory ($pulse_runtime_dir) for worker startup." >&2
    exit 1
fi

if ! rm -f -- /tmp/.X99-lock /tmp/.X11-unix/X99; then
    echo "ERROR: Cannot clear stale Xvfb files for $DISPLAY (/tmp/.X99-lock and /tmp/.X11-unix/X99)." >&2
    exit 1
fi

wait_for_pulseaudio() {
    for _ in {1..25}; do
        if pactl info >/dev/null 2>&1; then
            return 0
        fi
        sleep 0.2
    done
    return 1
}

# Start PulseAudio in user mode.
if ! pulseaudio -D --exit-idle-time=-1 --log-level=info || ! wait_for_pulseaudio; then
    echo "ERROR: PulseAudio failed to start or accept connections for UID $USER_ID (runtime directory: $pulse_runtime_dir)." >&2
    exit 1
fi

echo "✓ PulseAudio is running"

# Teams plays audio to the null sink, and ffmpeg records its monitor source.
if ! pactl load-module module-null-sink sink_name=virtual_output sink_properties=device.description=Virtual_Output ||
   ! pactl set-default-sink virtual_output; then
    echo "ERROR: PulseAudio could not configure the virtual_output sink for worker audio capture." >&2
    exit 1
fi

echo "Starting Xvfb on $DISPLAY for the worker"
xvfb-run --error-file=/dev/stderr --server-num=99 --server-args='-screen 0 1280x800x24' npm run start:worker
