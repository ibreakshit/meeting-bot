#!/usr/bin/env python3
"""Give the headless GNOME session the mouse and keyboard m5's desktop has.

A headless mutter has no input devices, so Chrome would report no pointer to pages
(the pointer and hover media queries). This opens a mutter remote desktop session,
whose virtual pointer and keyboard are ordinary seat devices, parks the pointer in
the screen's bottom-right corner, outside Chrome's window, and never moves it again.
It holds the session until mutter closes it, then exits so the sidecar stops.
"""

import sys

from gi.repository import Gio, GLib

SERVICE = "org.gnome.Mutter.RemoteDesktop"


def proxy(bus, path, interface):
    return Gio.DBusProxy.new_sync(bus, Gio.DBusProxyFlags.NONE, None, SERVICE, path, interface)


def main():
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)
    desktop = proxy(bus, "/org/gnome/Mutter/RemoteDesktop", SERVICE)
    (path,) = desktop.call_sync("CreateSession", None, Gio.DBusCallFlags.NONE, -1, None).unpack()
    session = proxy(bus, path, f"{SERVICE}.Session")
    session.call_sync("Start", None, Gio.DBusCallFlags.NONE, -1, None)
    session.call_sync("NotifyPointerMotionRelative", GLib.Variant("(dd)", (100000.0, 100000.0)), Gio.DBusCallFlags.NONE, -1, None)
    loop = GLib.MainLoop()
    session.connect("g-signal", lambda _proxy, _sender, signal, _args: signal == "Closed" and loop.quit())
    print("virtual-pointer: ready", flush=True)
    loop.run()
    print("virtual-pointer: mutter closed the session", file=sys.stderr, flush=True)
    return 1


if __name__ == "__main__":
    sys.exit(main())
