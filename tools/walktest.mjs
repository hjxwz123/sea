// Simulates the player walking from the spawn across the rocks and along the shore (headless).
import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'], protocolTimeout: 900000 });
const page = await browser.newPage();
await page.setViewport({ width: 480, height: 320 });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto('http://localhost:8082/?test=1&frames=2', { waitUntil: 'load' });
await page.waitForFunction('window.__done === true', { timeout: 800000, polling: 1000 });
const res = await page.evaluate(() => {
  const { player, rocks, terrain } = window.__app;
  const out = [];
  const step = (keys, n, label) => {
    player.keys.clear();
    keys.forEach((k) => player.keys.add(k));
    for (let i = 0; i < n; i++) { player.update(1 / 60); }
    out.push(`${label}: pos=(${player.pos.x.toFixed(2)}, ${player.pos.y.toFixed(2)}, ${player.pos.z.toFixed(2)}) mode=${player.mode} ground=${player.onGround} terrain=${terrain.heightAt(player.pos.x, player.pos.z).toFixed(2)} rock=${rocks.heightAt(player.pos.x, player.pos.z).toFixed(2)}`);
  };
  out.push(`spawn: pos=(${player.pos.x.toFixed(2)}, ${player.pos.y.toFixed(2)}, ${player.pos.z.toFixed(2)}) nearRocks=${rocks.near.length / 2}`);
  player.yaw = 0;
  step(['KeyW'], 60, 'forward 1s');
  step(['KeyW'], 120, 'forward 3s');
  step(['KeyW', 'Space'], 30, 'jump fwd');
  step([], 60, 'idle');
  player.yaw = Math.PI * 0.75; // toward the beach / land
  step(['KeyW', 'ShiftLeft'], 300, 'run to land 5s');
  player.yaw = 0;
  step(['KeyW', 'ShiftLeft'], 900, 'run seaward 15s');
  player.toggleFly();
  player.pitch = 0.3;
  step(['KeyW'], 180, 'fly 3s');
  return out;
});
console.log(res.join('\n'));
console.log(logs.filter((l) => /error|warn/i.test(l)).slice(0, 10).join('\n'));
await browser.close();
