#!/usr/bin/env python3
"""Keep every Chrome target in this sidecar reporting the same Windows machine.

Linux Chrome can only change its user agent and client hints per DevTools target.
This agent holds one browser-level DevTools session that auto-attaches to every
page, frame and worker while it is paused before its first script, applies the
Windows identity, and only then lets it run.

A small script, run before any page or worker script, covers what Chrome has no
override for: navigator.platform (Chrome applies the DevTools override only for
the last-attached client and never in workers), a service worker's user agent
(fixed when it starts, before any override) and WebGL, which the sidecar
renders with SwiftShader instead of Direct3D 11. WebGL reports the reference
machine's vendor, renderer, limits, shader precision and extensions; extensions
SwiftShader adds are hidden, and ones only Direct3D has cannot be added.

The process exits if Chrome goes away or a target cannot be configured, so the
container stops instead of leaking the Linux identity.
"""

import asyncio
import itertools
import json
import os
import sys
import urllib.request

import websockets

CDP_HTTP = f"http://127.0.0.1:{os.environ.get('CHROME_REMOTE_DEBUGGING_PORT', '9222')}"
PLATFORM_VERSION = os.environ.get("WINDOWS_PLATFORM_VERSION", "19.0.0")
WEBGL_REFERENCE = os.environ.get("WINDOWS_WEBGL_REFERENCE", "/etc/chrome-cdp/windows-webgl.json")
WINDOWS_UA_PLATFORM = "Windows NT 10.0; Win64; x64"
NAVIGATOR_PLATFORM = "Win32"
PAGE_TYPES = {"page", "iframe"}
WORKER_TYPES = {"worker", "shared_worker", "service_worker"}
COMMAND_TIMEOUT = 10

# Proxies keep each replaced function's name, length and [native code] source text.
PATCH_TEMPLATE = """(() => {
  const platform = __PLATFORM__;
  const userAgent = __USER_AGENT__;
  const platformVersion = __PLATFORM_VERSION__;
  const reference = __WEBGL__;
  const nativeSource = new WeakMap();
  const toString = Function.prototype.toString;
  const disguise = (fake, real) => { nativeSource.set(fake, real); return fake; };
  Function.prototype.toString = disguise(new Proxy(toString, {
    apply(target, self, args) { return Reflect.apply(target, nativeSource.get(self) || self, args); },
  }), toString);
  const replace = (proto, name, kind, wrap) => {
    const descriptor = proto && Object.getOwnPropertyDescriptor(proto, name);
    if (!descriptor || !descriptor[kind]) return;
    descriptor[kind] = disguise(new Proxy(descriptor[kind], { apply: wrap }), descriptor[kind]);
    Object.defineProperty(proto, name, descriptor);
  };
  for (const name of ['Navigator', 'WorkerNavigator']) {
    replace(self[name] && self[name].prototype, 'platform', 'get', () => platform);
  }
  if (self.ServiceWorkerGlobalScope && self instanceof ServiceWorkerGlobalScope) {
    replace(WorkerNavigator.prototype, 'userAgent', 'get', () => userAgent);
    replace(WorkerNavigator.prototype, 'appVersion', 'get', () => userAgent.slice('Mozilla/'.length));
    const data = self.NavigatorUAData && NavigatorUAData.prototype;
    const windows = (values) => ({ ...values, platform: 'Windows', ...('platformVersion' in values ? { platformVersion } : {}) });
    replace(data, 'platform', 'get', () => 'Windows');
    replace(data, 'getHighEntropyValues', 'value', (target, uaData, args) => Reflect.apply(target, uaData, args).then(windows));
    replace(data, 'toJSON', 'value', (target, uaData, args) => windows(Reflect.apply(target, uaData, args)));
  }
  const strings = new Map([[0x9245, reference.vendor], [0x9246, reference.renderer]]);
  for (const [name, key] of [['WebGLRenderingContext', 'webgl'], ['WebGL2RenderingContext', 'webgl2']]) {
    const constants = self[name];
    const proto = constants && constants.prototype;
    if (!proto) continue;
    const { extensions, limits, precision } = reference[key];
    const allowed = new Set(extensions.map((extension) => extension.toLowerCase()));
    const values = new Map(Object.values(limits).map((limit) => [limit.enum, limit.value]));
    const shaders = { [constants.VERTEX_SHADER]: 'VERTEX_SHADER', [constants.FRAGMENT_SHADER]: 'FRAGMENT_SHADER' };
    const formats = ['LOW_FLOAT', 'MEDIUM_FLOAT', 'HIGH_FLOAT', 'LOW_INT', 'MEDIUM_INT', 'HIGH_INT'];
    const formatNames = Object.fromEntries(formats.map((format) => [constants[format], format]));
    replace(proto, 'getParameter', 'value', (target, gl, args) => {
      const value = Reflect.apply(target, gl, args);
      if (value === null) return value;
      if (strings.has(args[0])) return strings.get(args[0]);
      if (!values.has(args[0])) return value;
      const windows = values.get(args[0]);
      return ArrayBuffer.isView(value) ? new value.constructor(windows) : windows;
    });
    replace(proto, 'getSupportedExtensions', 'value', (target, gl, args) => {
      const value = Reflect.apply(target, gl, args);
      return value && value.filter((extension) => allowed.has(extension.toLowerCase()));
    });
    replace(proto, 'getExtension', 'value', (target, gl, args) =>
      allowed.has(String(args[0]).toLowerCase()) ? Reflect.apply(target, gl, args) : null);
    // Format objects cannot be constructed: return the real one with the Windows values.
    replace(proto, 'getShaderPrecisionFormat', 'value', (target, gl, args) => {
      const real = Reflect.apply(target, gl, args);
      const windows = precision[`${shaders[args[0]]}.${formatNames[args[1]]}`];
      const matches = (f) => f && f.rangeMin === windows[0] && f.rangeMax === windows[1] && f.precision === windows[2];
      if (!real || !windows || matches(real)) return real;
      for (const format of formats) {
        const candidate = Reflect.apply(target, gl, [args[0], constants[format]]);
        if (matches(candidate)) return candidate;
      }
      return real;
    });
  }
})();"""


def identity_patch(override):
    with open(WEBGL_REFERENCE, encoding="utf-8") as reference:
        webgl = json.load(reference)
    return (PATCH_TEMPLATE
            .replace("__PLATFORM__", json.dumps(NAVIGATOR_PLATFORM))
            .replace("__USER_AGENT__", json.dumps(override["userAgent"]))
            .replace("__PLATFORM_VERSION__", json.dumps(PLATFORM_VERSION))
            .replace("__WEBGL__", json.dumps(webgl, separators=(",", ":"))))


class DevTools:
    def __init__(self, ws):
        self.ws = ws
        self.ids = itertools.count(1)
        self.pending = {}
        self.attached = asyncio.Queue()

    async def post(self, method, params=None, session=None):
        """Send a command now; await the returned coroutine for its result."""
        message_id = next(self.ids)
        future = asyncio.get_running_loop().create_future()
        self.pending[message_id] = future
        message = {"id": message_id, "method": method, "params": params or {}}
        if session:
            message["sessionId"] = session
        await self.ws.send(json.dumps(message))
        return self.result(method, future)

    async def result(self, method, future):
        result = await asyncio.wait_for(future, COMMAND_TIMEOUT)
        if "error" in result:
            raise RuntimeError(f"{method}: {result['error'].get('message')}")
        return result.get("result", {})

    async def send(self, method, params=None, session=None):
        return await (await self.post(method, params, session))

    async def run(self, session, commands):
        """Send commands in order without waiting between them, then wait for all.

        A paused service worker answers nothing until it runs, but still applies
        queued commands, in order, before its first script.
        """
        results = [await self.post(method, params, session) for method, params in commands]
        return await asyncio.gather(*results)

    async def read(self):
        async for raw in self.ws:
            message = json.loads(raw)
            if "id" in message:
                future = self.pending.pop(message["id"], None)
                if future and not future.done():
                    future.set_result(message)
            elif message.get("method") == "Target.attachedToTarget":
                self.attached.put_nowait(message["params"])
        raise ConnectionError("Chrome closed the DevTools connection")


async def native_identity(cdp):
    """Read Chrome's own brands and versions so only the platform is replaced."""
    # userAgentData needs a secure context; about:blank is not one. A temporary
    # incognito context would start extension workers that outlive it, so use a tab.
    target = (await cdp.send("Target.createTarget", {"url": "chrome://version/", "background": True}))["targetId"]
    try:
        session = (await cdp.send("Target.attachToTarget", {"targetId": target, "flatten": True}))["sessionId"]
        evaluated = await cdp.send("Runtime.evaluate", {
            "expression": """navigator.userAgentData.getHighEntropyValues([
              'architecture', 'bitness', 'brands', 'formFactors', 'fullVersionList', 'model',
              'uaFullVersion', 'wow64']).then((hints) => ({ ...hints, userAgent: navigator.userAgent }))""",
            "awaitPromise": True,
            "returnByValue": True,
        }, session)
        if "exceptionDetails" in evaluated:
            raise RuntimeError(f"reading client hints: {evaluated['exceptionDetails'].get('text')}")
        return evaluated["result"]["value"]
    finally:
        await cdp.send("Target.closeTarget", {"targetId": target})


def windows_override(native):
    linux_platform = native["userAgent"].split("(", 1)[1].split(")", 1)[0]
    return {
        "userAgent": native["userAgent"].replace(linux_platform, WINDOWS_UA_PLATFORM, 1),
        "platform": NAVIGATOR_PLATFORM,
        "userAgentMetadata": {
            "brands": native["brands"],
            "fullVersionList": native["fullVersionList"],
            "fullVersion": native["uaFullVersion"],
            "platform": "Windows",
            "platformVersion": PLATFORM_VERSION,
            "architecture": native["architecture"],
            "model": "",
            "mobile": False,
            "bitness": native["bitness"],
            "wow64": False,
            "formFactors": ["Desktop"],
        },
    }


def gone(err):
    """True when the target closed while it was being configured."""
    text = str(err).lower()
    return isinstance(err, RuntimeError) and any(
        phrase in text for phrase in ("not found", "closed", "no session", "no target"))


def is_web_content(info):
    return info["type"] in PAGE_TYPES | WORKER_TYPES and not info.get("url", "").startswith(("chrome-extension://", "chrome://", "devtools://"))


async def configure(cdp, override, patch, attached):
    session = attached["sessionId"]
    info = attached["targetInfo"]
    kind = info["type"]
    try:
        # Every new target waits here until configured. Chrome's own extension workers and
        # UI are not web content: release them at once, since a held session keeps their
        # targets alive after an incognito context is gone, which breaks Playwright.
        if attached.get("waitingForDebugger") and is_web_content(info):
            if kind in PAGE_TYPES:
                identity = [
                    ("Emulation.setUserAgentOverride", override),
                    # New-document scripts only run while the Page domain is enabled.
                    ("Page.enable", None),
                    ("Page.addScriptToEvaluateOnNewDocument", {"source": patch, "runImmediately": True}),
                ]
            else:
                identity = [("Network.setUserAgentOverride", override), ("Runtime.evaluate", {"expression": patch})]
            await cdp.run(session, [
                *identity,
                # Out-of-process frames and dedicated workers attach through their parent.
                ("Target.setAutoAttach", {"autoAttach": True, "waitForDebuggerOnStart": True, "flatten": True}),
                ("Runtime.runIfWaitingForDebugger", None),
            ])
            return
        if attached.get("waitingForDebugger"):
            await cdp.send("Runtime.runIfWaitingForDebugger", None, session)
        await cdp.send("Target.detachFromTarget", {"sessionId": session})
    except Exception as err:  # noqa: BLE001 - a live target must not run unconfigured
        if not gone(err):
            raise RuntimeError(f"configuring {kind} {info.get('url')!r}: {err!r}") from err


async def main():
    with urllib.request.urlopen(f"{CDP_HTTP}/json/version", timeout=COMMAND_TIMEOUT) as response:
        browser_ws = json.load(response)["webSocketDebuggerUrl"]
    async with websockets.connect(browser_ws, max_size=None, ping_interval=None) as ws:
        cdp = DevTools(ws)
        reader = asyncio.create_task(cdp.read())
        override = windows_override(await native_identity(cdp))
        patch = identity_patch(override)
        await cdp.send("Target.setAutoAttach", {"autoAttach": True, "waitForDebuggerOnStart": True, "flatten": True})
        print(f"windows-identity: ready, {override['userAgent']}", flush=True)
        tasks = set()
        failures = []

        def settle(task):
            tasks.discard(task)
            if not task.cancelled() and task.exception():
                failures.append(task.exception())
                reader.cancel()

        while True:
            getter = asyncio.create_task(cdp.attached.get())
            done, _ = await asyncio.wait({reader, getter}, return_when=asyncio.FIRST_COMPLETED)
            if reader in done:
                getter.cancel()
                if failures:
                    raise failures[0]
                reader.result()
            task = asyncio.create_task(configure(cdp, override, patch, getter.result()))
            tasks.add(task)
            task.add_done_callback(settle)

if __name__ == "__main__":
    try:
        asyncio.run(main())
    except (asyncio.CancelledError, Exception) as err:  # noqa: BLE001 - any failure must stop the sidecar
        print(f"windows-identity: {err!r}", file=sys.stderr, flush=True)
        sys.exit(1)
