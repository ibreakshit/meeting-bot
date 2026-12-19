import { Frame, Page } from 'playwright';
import { pressControl } from './meetingKeyboard';

/** Dismiss Zoom's known advisory overlays without touching meeting or recording controls. */
export async function installZoomNoticeDismissal(frame: Frame | Page): Promise<() => Promise<void>> {
  await frame.evaluate(() => {
    const noticeWindow = window as typeof window & { stopMeetingBotZoomNotices?: () => void };
    noticeWindow.stopMeetingBotZoomNotices?.();

    const overlaySelector = [
      '[role="alert"]', '[role="status"]', '[role="tooltip"]', '[role="dialog"]',
      '[class*="notification"]', '[class*="toast"]', '[class*="tooltip"]',
      '[class*="popover"]', '[class*="banner"]',
    ].join(',');
    const isVisible = (element: HTMLElement) => element.getClientRects().length > 0
      && getComputedStyle(element).visibility !== 'hidden';
    const hiddenPanels = new Map<HTMLElement, { value: string; priority: string }>();
    const restorePanel = (panel: HTMLElement) => {
      const previous = hiddenPanels.get(panel);
      if (!previous) return;
      panel.style.setProperty('display', previous.value, previous.priority);
      hiddenPanels.delete(panel);
    };
    const dismissNotices = () => {
      document.querySelectorAll('[data-meeting-bot-zoom-dismiss=ready]').forEach(button => button.removeAttribute('data-meeting-bot-zoom-dismiss'));
      for (const panel of hiddenPanels.keys()) {
        if (!panel.isConnected || !panel.matches(overlaySelector)) restorePanel(panel);
      }
      for (const panel of document.querySelectorAll<HTMLElement>(overlaySelector)) {
        if (!isVisible(panel) && !hiddenPanels.has(panel)) continue;
        const text = (panel.innerText || '').replace(/\s+/g, ' ').trim();
        // Match the observed advice, not arbitrary alerts or participant messages.
        const isNotes = /^Introducing My Notes/i.test(text);
        const isDevice = /^(?:Please enable access to your microphone and camera for the best experience\.|Cannot detect your (?:camera|microphone)\b)/i.test(text);
        const isHardware = /^For a better meeting experience, enable the option ['“]?Use graphics\/hardware acceleration/i.test(text);
        const isAppsTooltip = text === 'See apps that are accessing your meeting content';
        if (!(isNotes || isDevice || isHardware || isAppsTooltip) || text.length > 1500
          || /\b(recording|recorded|consent)\b/i.test(text)
          || panel.querySelector('video, canvas, iframe, input, textarea')) {
          // Zoom can reuse a toast container for a different message later.
          restorePanel(panel);
          continue;
        }
        if (hiddenPanels.has(panel)) continue;

        const dismissButton = [...panel.querySelectorAll<HTMLElement>('button, [role="button"]')]
          .find(button => {
            const label = (button.getAttribute('aria-label') || button.getAttribute('title') || button.textContent || '').trim();
            return isVisible(button) && (/^(close(?: notification)?|dismiss|[×✕x])$/i.test(label)
              || (isNotes && /^got it$/i.test(label)));
          });
        if (dismissButton && !dismissButton.hasAttribute('data-meeting-bot-zoom-dismiss')) {
          dismissButton.setAttribute('data-meeting-bot-zoom-dismiss', 'ready');
        } else if (!dismissButton && isVisible(panel)) {
          // Some Zoom advice has no close control. Hide only that recognized overlay.
          hiddenPanels.set(panel, {
            value: panel.style.getPropertyValue('display'),
            priority: panel.style.getPropertyPriority('display'),
          });
          panel.style.setProperty('display', 'none', 'important');
        }
      }
    };

    let pendingSweep: number | undefined;
    const observer = new MutationObserver(() => {
      if (pendingSweep !== undefined) return;
      pendingSweep = window.setTimeout(() => {
        pendingSweep = undefined;
        dismissNotices();
      }, 100);
    });
    const stop = () => {
      observer.disconnect();
      window.clearTimeout(pendingSweep);
      for (const panel of hiddenPanels.keys()) restorePanel(panel);
      document.querySelectorAll('[data-meeting-bot-zoom-dismiss]').forEach(button => button.removeAttribute('data-meeting-bot-zoom-dismiss'));
      window.removeEventListener('pagehide', stop);
      delete noticeWindow.stopMeetingBotZoomNotices;
    };
    noticeWindow.stopMeetingBotZoomNotices = stop;
    window.addEventListener('pagehide', stop, { once: true });
    dismissNotices();
    observer.observe(document.body, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'],
    });
  });

  const ready = frame.locator('[data-meeting-bot-zoom-dismiss=ready]:visible').first();
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const sweep = async () => {
    for (let attempts = 0; attempts < 10 && !stopped && await ready.isVisible(); attempts++) {
      const button = await ready.elementHandle({ timeout: 500 });
      if (!button) continue;
      try {
        await pressControl(ready);
      } catch {
        // A replaced or unreachable control should not interrupt the recording.
      } finally {
        await button.evaluate(element => {
          if (element.hasAttribute('data-meeting-bot-zoom-dismiss')) {
            element.setAttribute('data-meeting-bot-zoom-dismiss', 'attempted');
          }
        }).catch(() => undefined);
        await button.dispose();
      }
    }
  };
  await sweep();
  let pending: Promise<void> = Promise.resolve();
  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      pending = sweep().catch(() => undefined).then(schedule);
    }, 300);
    timer.unref();
  };
  schedule();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await pending;
    // Recording normally closes the browser before this cleanup runs.
    await frame.evaluate(() => {
      (window as typeof window & { stopMeetingBotZoomNotices?: () => void }).stopMeetingBotZoomNotices?.();
    }).catch(() => undefined);
  };
}
