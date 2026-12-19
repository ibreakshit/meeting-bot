// Open the fingerprint probe through the worker's own browser setup.
// Usage: CHROME_CDP_URL=http://127.0.0.1:19223 npx ts-node --transpile-only \
//   scripts/testing/fingerprint/measure-bot.ts LABEL [PROBE_ORIGIN]
import createBrowserContext, { closeBotBrowser } from '../../../src/lib/chromium';

async function main() {
  const [label, origin = 'http://127.0.0.1:18900'] = process.argv.slice(2);
  if (!label) throw new Error('usage: measure-bot.ts LABEL [PROBE_ORIGIN]');
  const page = await createBrowserContext(origin, 'fingerprint', 'google');
  await page.goto(`${origin}/?label=${encodeURIComponent(label)}`);
  await page.waitForFunction(() => (window as unknown as { __fingerprint?: unknown }).__fingerprint, null, { timeout: 60000 });
  await page.waitForTimeout(500);
  await closeBotBrowser(page);
}

main().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
