// Renders docs/brand/hero.html to docs/brand/hero.png (2x). Refresh the app shot first with:
//   npx playwright test e2e/smoke/screenshots.spec.ts -g hero
// Set CHROME_PATH to use a Chrome you already have.
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const html = fileURLToPath(new URL('../../docs/brand/hero.html', import.meta.url));
const out = fileURLToPath(new URL('../../docs/brand/hero.png', import.meta.url));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1400, height: 690 }, deviceScaleFactor: 2 });
await page.goto('file://' + html);
await page.evaluate(async () => { await document.fonts.ready; });
await page.waitForTimeout(200);
await page.screenshot({ path: out });
await browser.close();
console.log('wrote', out);
