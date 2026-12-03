// Copies the web pages into www/ for the iOS app (Capacitor), then into the
// Xcode project.
//
//   MAFIA_SERVER=https://play.example.com npm run build:app    for the App Store
//   npm run build:app -- --dev                                for the Simulator
//
// The app loads these files from inside itself, so the phone page becomes
// index.html (the app's home screen) and config.js points at the game server.
// --dev points at http://localhost:3000, which the iOS Simulator reaches on
// this Mac: run `npm start` alongside it.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const dev = process.argv.includes('--dev');
const server = String(process.env.MAFIA_SERVER || (dev ? 'http://localhost:3000' : '')).replace(/\/+$/, '');
const valid = dev ? /^https?:\/\/[^/]+$/ : /^https:\/\/[^/]+$/;
if (!valid.test(server)) {
  console.error('\n  Set MAFIA_SERVER to the hosted game server, for example:');
  console.error('  MAFIA_SERVER=https://quiet-town.fly.dev npm run build:app\n');
  console.error('  It has to be https: iOS blocks plain http from apps.');
  console.error('  To try the app in the Simulator against this Mac: npm run build:app -- --dev\n');
  process.exit(1);
}

const root = path.join(__dirname, '..');
const src = path.join(root, 'public');
const out = path.join(root, 'www');

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(src, out, { recursive: true });
fs.renameSync(path.join(out, 'play.html'), path.join(out, 'index.html'));
// The privacy and support pages are served by the game server (with its
// contact address); the app links to them there.
for (const f of ['privacy.html', 'support.html']) fs.rmSync(path.join(out, f), { force: true });
fs.writeFileSync(
  path.join(out, 'config.js'),
  `// Written by scripts/build-app.js. Edit public/config.js for the web version.\nwindow.MAFIA_CONFIG = {\n  server: ${JSON.stringify(server)},\n};\n`,
);
console.log(`\n  Built www/ for the app, talking to ${server}${dev ? ' (Simulator only)' : ''}.`);

if (fs.existsSync(path.join(root, 'ios'))) {
  execFileSync(process.execPath, [require.resolve('@capacitor/cli/bin/capacitor'), 'sync', 'ios'], { cwd: root, stdio: 'inherit' });
  console.log('\n  Copied into ios/. Open it in Xcode with: npx cap open ios\n');
} else {
  console.log('  No ios/ project yet. Create it with: npx cap add ios\n');
}
