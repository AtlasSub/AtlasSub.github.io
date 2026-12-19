import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mime = {'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};
let unavailable = false;
const server = http.createServer(async (req,res) => {
  if (unavailable) { req.socket.destroy(); return; }
  try {
    const pathname = new URL(req.url,'http://localhost').pathname;
    const name = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!name.startsWith(root + path.sep)) { res.writeHead(404).end(); return; }
    const data = await fs.readFile(name);
    res.writeHead(200, {'Content-Type': mime[path.extname(name)] || 'application/octet-stream'}).end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({executablePath:process.env.CHROME || '/usr/bin/google-chrome', args:['--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
try {
  const p = await browser.newPage();
  await p.goto(origin);
  await p.waitForFunction(() => !!navigator.serviceWorker.controller);
  const ready = await p.evaluate(async () => {
    const key = (await caches.keys()).find(k => k.endsWith(':v1.8.48'));
    if (!key) return false;
    const bucket = await caches.open(key);
    const routes = ['./index.html','./app.js?v=1.8.48','./styles.css?v=1.8.48','./translator-engine.js?v=1.8.48'];
    return (await Promise.all(routes.map(url => bucket.match(new URL(url, location.href))))).every(Boolean) && (await fetch('/index.html')).ok;
  });
  assert.equal(ready,true);
  unavailable = true;
  const navigation = await p.goto(origin, {waitUntil:'load'});
  assert.equal(navigation.fromServiceWorker(),true);
  await p.locator('#btnOpenAiModal').click();
  assert.match(await p.locator('.ai-free-pill').textContent(), /1\.8\.48/);
  await p.locator('[data-ai-jump="aiFallbackSection"]').click();
  const rows = p.locator('#aiOrderList > li');
  const lastKey = await rows.last().getAttribute('data-order-key');
  await rows.last().locator('[data-order-action="top"]').click();
  assert.equal(await rows.first().getAttribute('data-order-key'),lastKey);
  console.log('PASS cached 1.8.48 navigation and promotion while local origin is unavailable');
} finally { await browser.close(); server.close(); }
