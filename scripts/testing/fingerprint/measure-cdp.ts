// Open the fingerprint probe in an existing Chrome over CDP with plain Playwright,
// reusing its first blank tab, as the D1 Windows join did. Start that Chrome with a
// fresh profile so the probe is its first navigation.
// Usage: npx ts-node --transpile-only scripts/testing/fingerprint/measure-cdp.ts \
//   CDP_URL LABEL [PROBE_ORIGIN]
import { chromium } from 'playwright';

async function main() {
  const [cdpUrl, label, origin = 'http://127.0.0.1:18900'] = process.argv.slice(2);
  if (!cdpUrl || !label) throw new Error('usage: measure-cdp.ts CDP_URL LABEL [PROBE_ORIGIN]');
  const browser = await chromium.connectOverCDP(cdpUrl);
  const pages = browser.contexts().flatMap((context) => context.pages());
  const page = pages.find((candidate) => candidate.url() === 'about:blank') || pages[0];
  await page.goto(`${origin}/?label=${encodeURIComponent(label)}`);
  await page.waitForFunction(() => (window as unknown as { __fingerprint?: unknown }).__fingerprint, null, { timeout: 60000 });
  await page.goto('about:blank');
  await browser.close();
}

main().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
