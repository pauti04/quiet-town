// Draws every icon and splash image from one piece of artwork, using the
// Google Chrome on this computer:
//
//   npm run icons
//
// Writes:
//   public/            icons for the web version and "Add to Home Screen"
//   resources/         sources for the native apps: run `npx @capacitor/assets generate`
//   store/play/        the 512 x 512 Play Store icon
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch, dropAlpha } = require('./chrome');
const { art } = require('./art');

const root = path.join(__dirname, '..');

const OUTPUTS = [
  // Web: browser tabs, Android "Install app", iOS "Add to Home Screen".
  { file: 'public/icon-192.png', size: 192, frame: 'rounded' },
  { file: 'public/icon-512.png', size: 512, frame: 'rounded' },
  { file: 'public/icon-maskable.png', size: 512, frame: 'square', scale: 0.8 },
  { file: 'public/apple-touch-icon.png', size: 180, frame: 'square', opaque: true },
  // Native apps, in the layout @capacitor/assets expects.
  { file: 'resources/icon-only.png', size: 1024, frame: 'square', opaque: true },
  { file: 'resources/icon-foreground.png', size: 1024, frame: 'none', scale: 0.62 },
  { file: 'resources/icon-background.png', size: 1024, frame: 'sky', opaque: true },
  { file: 'resources/splash.png', size: 2732, frame: 'flat', scale: 0.42, bar: false, opaque: true },
  { file: 'resources/splash-dark.png', size: 2732, frame: 'flat', scale: 0.42, bar: false, opaque: true },
  // Play Console store listing (Play rounds the corners itself).
  { file: 'store/play/icon-512.png', size: 512, frame: 'square' },
];

(async () => {
  const chrome = await launch();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mafia-icons-'));
  try {
    for (const o of OUTPUTS) {
      const html = path.join(tmp, 'icon.html');
      fs.writeFileSync(html, `<!doctype html><html><body style="margin:0;background:transparent">${art(o)}</body></html>`);
      const page = await chrome.page({ width: o.size, height: o.size, transparent: true });
      await page.goto('file://' + html);
      const out = await page.shot(path.join(root, o.file));
      await page.close();
      if (o.opaque) dropAlpha(out);
      console.log(`  ${o.file}  ${o.size} x ${o.size}${o.opaque ? ', no alpha' : ''}`);
    }
  } finally {
    await chrome.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
