// Several headless screenshots in one session (the world is generated once):
//   node tools/shots.mjs <outdir> <shots.json> [width] [height]
// shots.json: [{ "name": "beach", "view": { "cam": [x, y, z, yawDeg, pitchDeg], "t": 12 }, "frames": 3 },
//              { "name": "fly", "view": { "plane": { "x": 0, "y": 200, "z": 0, "yaw": 0, "cam": "chase" } } }]
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const [,, outdir = 'shots', specFile, w = '960', h = '540', base = 'http://localhost:8082/'] = process.argv;
const spec = JSON.parse(fs.readFileSync(specFile, 'utf8'));
fs.mkdirSync(outdir, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    '--enable-webgl', '--disable-dev-shm-usage', `--window-size=${w},${h}`],
  protocolTimeout: 1800 * 1000,
});
const page = await browser.newPage();
await page.setViewport({ width: +w, height: +h, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
const t0 = Date.now();
await page.goto(`${base}?test=1&frames=2${spec.query || ''}`, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction('window.__done === true || !!document.querySelector("#error:not(.hidden)")', { timeout: 900000, polling: 1000 });
const err = await page.evaluate(() => { const e = document.querySelector('#error:not(.hidden)'); return e ? e.textContent : ''; });
if (err) { console.log('ERROR PANEL:', err); console.log(logs.join('\n')); await browser.close(); process.exit(1); }
console.log(`world ready in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
for (const s of spec.shots || spec) {
  const t1 = Date.now();
  await page.evaluate((v) => window.__app.view(v), s.view || {});
  if (s.pre) await page.evaluate(s.pre);
  // let the terrain and objects stream in around the new view
  await page.waitForFunction('window.__app.settled()', { timeout: 600000, polling: 500 });
  await page.evaluate((n) => window.__app.run(n), s.frames || 3);
  await page.waitForFunction('window.__done === true', { timeout: 900000, polling: 500 });
  if (s.post) console.log(s.name, 'post:', await page.evaluate(s.post));
  const file = path.join(outdir, `${s.name}.png`);
  await page.screenshot({ path: file });
  const stats = await page.evaluate(() => JSON.stringify(window.__stats));
  console.log(`${s.name}: ${((Date.now() - t1) / 1000).toFixed(0)}s ${stats}`);
}
const uniq = [...new Set(logs)].filter((l) => !/GPU stall|swiftshader|WebGL-|GroupMarker/i.test(l));
if (uniq.length) console.log(uniq.slice(0, 40).join('\n').slice(0, 8000));
await browser.close();
