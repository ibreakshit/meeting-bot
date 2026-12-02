#!/bin/bash
set -euo pipefail

image=${1:?Usage: $0 WORKER_IMAGE}
project=meeting-bot-restart-test-$$
container=$project-worker

cleanup() {
    local status=$?
    if (( status != 0 )); then
        docker logs "$container" >&2 || true
    fi
    docker rm -f "$container" >/dev/null
}

wait_for_worker() {
    for _ in {1..30}; do
        if docker exec "$container" bash -ec '
            export XDG_RUNTIME_DIR=/run/user/0
            test "$(pactl get-default-sink)" = virtual_output
            pactl list sources short | grep -Fq virtual_output.monitor
            curl -fsS http://localhost:3000/health >/dev/null
            for authority in /tmp/xvfb-run.*/Xauthority; do
                if XAUTHORITY="$authority" xdpyinfo -display :99 >/dev/null 2>&1; then
                    exit 0
                fi
            done
            exit 1
        ' 2>/dev/null; then
            echo "Worker HTTP health, PulseAudio monitor and Xvfb display are ready ($1)."
            return 0
        fi
        if [[ $(docker inspect --format '{{.State.Running}}' "$container") != true ]]; then
            break
        fi
        sleep 1
    done
    echo "Worker did not become ready ($1)." >&2
    return 1
}

docker compose -p "$project" -f - run -d --no-deps --name "$container" worker <<EOF
services:
  worker:
    image: "$image"
    network_mode: none
    command: ["/bin/bash", "./start.sh"]
    environment:
      REDIS_CONSUMER_ENABLED: "false"
EOF
trap cleanup EXIT

wait_for_worker "initial start"
docker restart "$container" >/dev/null
wait_for_worker "plain Docker restart"
docker restart --time 0 "$container" >/dev/null
wait_for_worker "abrupt restart"

# An old Xvfb PID can be assigned to a different live process after restart.
docker exec "$container" bash -ec '
    test -f /run/user/0/pulse/pid
    test -S /run/user/0/pulse/native
    test -S /tmp/.X11-unix/X99
    printf "%10d\n" 1 > /tmp/.X99-lock
'
docker restart --time 0 "$container" >/dev/null
wait_for_worker "abrupt restart with a stale X lock pointing to a live PID"
