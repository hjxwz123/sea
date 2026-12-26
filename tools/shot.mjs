// Headless screenshot helper (software WebGL via SwiftShader).
// node tools/shot.mjs <url> <out.png> [width] [height] [timeoutSec]
import puppeteer from 'puppeteer-core';

const [,, url, out = 'shot.png', w = '960', h = '540', timeout = '600'] = process.argv;
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    '--enable-webgl', '--disable-dev-shm-usage', `--window-size=${w},${h}`],
  protocolTimeout: (+timeout + 60) * 1000,
});
const page = await browser.newPage();
await page.setViewport({ width: +w, height: +h, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => { const t = m.text(); logs.push(`[${m.type()}] ${t}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
const t0 = Date.now();
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
try {
  await page.waitForFunction('window.__done === true || !!document.querySelector("#error:not(.hidden)")', { timeout: +timeout * 1000, polling: 500 });
} catch (e) {
  logs.push('[timeout] ' + e.message);
}
await page.screenshot({ path: out });
const stats = await page.evaluate(() => JSON.stringify(window.__stats || null));
console.log('stats', stats);
const errText = await page.evaluate(() => { const e = document.querySelector('#error:not(.hidden)'); return e ? e.textContent : ''; });
console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
if (errText) console.log('ERROR PANEL:', errText);
const uniq = [...new Set(logs)];
console.log(uniq.slice(0, 60).join('\n').slice(0, 12000));
await browser.close();
