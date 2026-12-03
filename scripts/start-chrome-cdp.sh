#!/usr/bin/env bash
set -euo pipefail

export CHROME_REMOTE_DEBUGGING_ADDRESS="${CHROME_REMOTE_DEBUGGING_ADDRESS:-127.0.0.1}"
export CHROME_REMOTE_DEBUGGING_PORT="${CHROME_REMOTE_DEBUGGING_PORT:-9222}"
export CHROME_CDP_PROXY_ADDRESS="${CHROME_CDP_PROXY_ADDRESS:-0.0.0.0}"
export CHROME_CDP_PROXY_PORT="${CHROME_CDP_PROXY_PORT:-9223}"
export CHROME_URL="${CHROME_URL:-about:blank}"

# The sidecar runs Chrome the way m5 does: a GNOME (mutter) Wayland session on one
# 2560x1440 monitor, with the locale, time zone and appearance the image sets.
CHROME_SCREEN_SIZE="${CHROME_SCREEN_SIZE:-2560x1440}"
# m5 has 32 CPU threads; Chrome reads the count through libc (see sysinfo-shim.c).
export CHROME_CPU_COUNT="${CHROME_CPU_COUNT:-32}"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=ubuntu:GNOME XDG_SESSION_DESKTOP=ubuntu DESKTOP_SESSION=ubuntu
export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"

# A new, empty profile on every start, as in m5's reference run. Set
# CHROME_USER_DATA_DIR to keep a persistent profile instead.
if [ -z "${CHROME_USER_DATA_DIR:-}" ]; then
  CHROME_USER_DATA_DIR=/tmp/chrome-session
  rm -rf "$CHROME_USER_DATA_DIR"
fi
export CHROME_USER_DATA_DIR

mkdir -p "$CHROME_USER_DATA_DIR" "$XDG_RUNTIME_DIR"
# This container owns its session. An abrupt reboot leaves the previous compositor's,
# bus's and sound server's sockets and locks behind, and container restarts reuse PIDs.
rm -rf "$XDG_RUNTIME_DIR"/wayland-* "$XDG_RUNTIME_DIR/bus" "$XDG_RUNTIME_DIR/pulse"
# Profiles are private to this sidecar. Chrome's singleton files can retain a
# previous container's hostname and prevent startup after recreation.
rm -f "$CHROME_USER_DATA_DIR/SingletonLock" "$CHROME_USER_DATA_DIR/SingletonCookie" "$CHROME_USER_DATA_DIR/SingletonSocket"

cleanup() {
  local pid
  for pid in "${chrome_pid:-}" "${nginx_pid:-}" "${pointer_pid:-}" "${mutter_pid:-}" "${dbus_pid:-}"; do
    if [ -n "$pid" ]; then
      kill "$pid" >/dev/null 2>&1 || true
    fi
  done
  for pid in "${chrome_pid:-}" "${nginx_pid:-}" "${pointer_pid:-}" "${mutter_pid:-}" "${dbus_pid:-}"; do
    if [ -n "$pid" ]; then
      wait "$pid" >/dev/null 2>&1 || true
    fi
  done
}
trap cleanup EXIT
trap 'exit 0' INT TERM

pulseaudio --start --exit-idle-time=-1 || true

dbus-daemon --session --address="$DBUS_SESSION_BUS_ADDRESS" --nofork --nopidfile &
dbus_pid="$!"

mutter --wayland --headless --no-x11 --wayland-display="$WAYLAND_DISPLAY" \
  --virtual-monitor "$CHROME_SCREEN_SIZE" >/tmp/mutter.log 2>&1 &
mutter_pid="$!"
for _ in $(seq 1 150); do
  [ -S "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ] && break
  kill -0 "$mutter_pid" 2>/dev/null || break
  sleep 0.1
done
if [ ! -S "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ]; then
  echo "mutter failed to start a Wayland display" >&2
  cat /tmp/mutter.log >&2
  exit 1
fi
virtual-pointer > >(tee /tmp/virtual-pointer.log) 2>&1 &
pointer_pid="$!"
until grep -q 'virtual-pointer: ready' /tmp/virtual-pointer.log 2>/dev/null; do
  kill -0 "$pointer_pid" 2>/dev/null || { echo "virtual-pointer failed to start" >&2; exit 1; }
  sleep 0.1
done

cat >/tmp/chrome-cdp-nginx.conf <<EOF
pid /tmp/nginx.pid;
error_log /dev/stderr warn;

events {}

http {
  access_log off;
  client_body_temp_path /tmp/nginx-client-body;
  proxy_temp_path /tmp/nginx-proxy;
  fastcgi_temp_path /tmp/nginx-fastcgi;
  uwsgi_temp_path /tmp/nginx-uwsgi;
  scgi_temp_path /tmp/nginx-scgi;

  server {
    listen ${CHROME_CDP_PROXY_ADDRESS}:${CHROME_CDP_PROXY_PORT};

    location / {
      proxy_http_version 1.1;
      proxy_set_header Host 127.0.0.1:${CHROME_REMOTE_DEBUGGING_PORT};
      proxy_set_header Upgrade \$http_upgrade;
      proxy_set_header Connection "upgrade";
      # Chrome reports its DevTools socket using the (rewritten) Host header, so
      # /json* responses contain ws://127.0.0.1:${CHROME_REMOTE_DEBUGGING_PORT}/...
      # which a remote client (e.g. the bot in another container) can't reach.
      # Rewrite it back to the address the client used so connectOverCDP's second
      # hop comes through this proxy. Disable upstream compression so sub_filter
      # can see the body.
      proxy_set_header Accept-Encoding "";
      sub_filter_types application/json;
      sub_filter_once off;
      sub_filter "127.0.0.1:${CHROME_REMOTE_DEBUGGING_PORT}" "\$http_host";
      proxy_pass http://127.0.0.1:${CHROME_REMOTE_DEBUGGING_PORT};
    }
  }
}
EOF

# m5's reference Chrome ran with hardware acceleration off: software rendering and
# compositing, and no WebGL.
LD_PRELOAD=/usr/local/lib/libsysinfo-shim.so google-chrome-stable \
  --ozone-platform=wayland \
  --remote-debugging-address="$CHROME_REMOTE_DEBUGGING_ADDRESS" \
  --remote-debugging-port="$CHROME_REMOTE_DEBUGGING_PORT" \
  --remote-allow-origins='*' \
  --user-data-dir="$CHROME_USER_DATA_DIR" \
  --disable-gpu \
  --auto-accept-this-tab-capture \
  --no-first-run \
  --no-default-browser-check \
  --start-maximized \
  --disable-dev-shm-usage \
  --disable-background-timer-throttling \
  --disable-backgrounding-occluded-windows \
  --disable-renderer-backgrounding \
  --no-sandbox \
  "$CHROME_URL" &
chrome_pid="$!"

nginx -c /tmp/chrome-cdp-nginx.conf -g 'daemon off;' &
nginx_pid="$!"

wait -n "$chrome_pid" "$nginx_pid" "$pointer_pid" "$mutter_pid" "$dbus_pid"
