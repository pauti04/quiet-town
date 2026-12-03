// A small driver for the Google Chrome installed on this computer, used by the
// scripts that draw the app icons and the store screenshots. No packages: it
// talks to Chrome's DevTools protocol over Node's built-in WebSocket (Node 22).
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const CHROME_PATHS = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch() {
  if (typeof WebSocket === 'undefined') throw new Error('Needs Node 22 or newer (for the built-in WebSocket).');
  const bin = CHROME_PATHS.find((p) => fs.existsSync(p));
  if (!bin) throw new Error('Google Chrome was not found. Set CHROME to its path.');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mafia-chrome-'));
  const port = 9300 + Math.floor(Math.random() * 500);
  const proc = spawn(bin, [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio',
    '--force-color-profile=srgb', '--font-render-hinting=none', 'about:blank',
  ], { stdio: 'ignore' });

  let info = null;
  for (let i = 0; i < 100 && !info; i++) {
    await sleep(100);
    info = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json()).catch(() => null);
  }
  if (!info) { proc.kill(); throw new Error('Chrome did not start.'); }

  const ws = new WebSocket(info.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 1;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method) {
      for (const fn of listeners) fn(msg);
    }
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

  // A tab with its own cookies and storage, so several "phones" can each hold a seat.
  async function page({ width, height, scale = 1, mobile = false, touch = false, transparent = false } = {}) {
    const { browserContextId } = await send('Target.createBrowserContext');
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const s = (m, p) => send(m, p, sessionId);
    await s('Page.enable');
    await s('Runtime.enable');
    await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
    await s('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    if (touch) await s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    if (transparent) await s('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });

    const loaded = () => new Promise((resolve) => {
      const fn = (msg) => {
        if (msg.sessionId === sessionId && msg.method === 'Page.loadEventFired') {
          listeners.delete(fn);
          resolve();
        }
      };
      listeners.add(fn);
    });
    const api = {
      async goto(url) {
        const done = loaded();
        await s('Page.navigate', { url });
        await done;
        await api.eval('document.fonts.ready.then(() => true)');
      },
      async eval(expression) {
        const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text);
        return r.result.value;
      },
      async click(x, y) {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await s('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
        }
      },
      async shot(file) {
        const { data } = await s('Page.captureScreenshot', { format: 'png' });
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        return file;
      },
      close: () => send('Target.disposeBrowserContext', { browserContextId }),
    };
    return api;
  }

  return {
    page,
    async close() {
      try { ws.close(); } catch {}
      proc.kill();
      await sleep(200);
      fs.rmSync(profile, { recursive: true, force: true });
    },
  };
}

// Chrome saves screenshots with an alpha channel. The App Store refuses app
// icons that have one, even a fully opaque one, so this rewrites a PNG as
// plain RGB.
function dropAlpha(file) {
  const buf = fs.readFileSync(file);
  let pos = 8;
  let ihdr = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') ihdr = data;
    if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const depth = ihdr[8];
  const color = ihdr[9];
  if (color === 2) return; // already RGB
  if (depth !== 8 || color !== 6 || ihdr[12] !== 0) throw new Error(`${file}: expected an 8-bit RGBA PNG`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * bpp;
  const rgba = Buffer.alloc(stride * height);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? rgba[out + x - bpp] : 0;
      const b = y > 0 ? rgba[out - stride + x] : 0;
      const c = x >= bpp && y > 0 ? rgba[out - stride + x - bpp] : 0;
      const v = line[x];
      rgba[out + x] = (filter === 0 ? v : filter === 1 ? v + a : filter === 2 ? v + b : filter === 3 ? v + ((a + b) >> 1) : v + paeth(a, b, c)) & 255;
    }
  }
  const rgb = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (width * 3 + 1);
    rgb[o] = 0;
    for (let x = 0; x < width; x++) rgba.copy(rgb, o + 1 + x * 3, y * stride + x * 4, y * stride + x * 4 + 3);
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const header = Buffer.from(ihdr);
  header[9] = 2;
  fs.writeFileSync(file, Buffer.concat([
    buf.subarray(0, 8),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rgb, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]));
}

module.exports = { launch, dropAlpha, sleep };
