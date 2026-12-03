// Plays a scripted 8-player game against a private copy of the server and
// captures the store screenshots along the way, using the Google Chrome on
// this computer:
//
//   MAFIA_SERVER=https://play.<your-domain> npm run screenshots
//   npm run screenshots -- --captions-only    (redo captions on the last captures)
//
// MAFIA_SERVER is the address shown on the host screen and in its QR code.
// Writes, under store/:
//   raw/                    plain captures (phone 1320 x 2868, iPad 2752 x 2064)
//   app-store/iphone-6.9/   1320 x 2868, with a caption
//   app-store/ipad-13/      2752 x 2064, with a caption
//   play/phone/             1080 x 1920, with a caption
//   play/feature-graphic.png  1024 x 500
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch, sleep } = require('./chrome');
const { art } = require('./art');

const root = path.join(__dirname, '..');
const out = (...p) => path.join(root, 'store', ...p);
const PORT = Number(process.env.SHOT_PORT) || 3190;
const BASE = `http://127.0.0.1:${PORT}`;
const SHOWN = String(process.env.MAFIA_SERVER || 'https://play.example.com').replace(/\/+$/, '');

const PHONE = { width: 440, height: 956, scale: 3, mobile: true, touch: true }; // iPhone 6.9"
const TABLET = { width: 1376, height: 1032, scale: 2, mobile: false, touch: true }; // iPad 13", landscape
const CAST = ['Maya', 'Theo', 'Priya', 'Jonas', 'Lena', 'Omar', 'Sofia', 'Kenji'];

const PHONE_SHOTS = [
  ['01-home', 'The party game of lies and late nights.'],
  ['02-role', 'Your role, dealt face down.'],
  ['03-mafia', 'The Mafia choose together, in silence.'],
  ['04-detective', 'The Detective learns the truth.'],
  ['05-day', 'Mark who you suspect. Keep it to yourself.'],
  ['06-vote', 'Then vote someone out.'],
  ['07-over', 'Every secret comes out at the end.'],
];
const HOST_SHOTS = [
  ['01-lobby', 'One scan and everyone is in.'],
  ['02-night', 'The host screen runs the night, out loud.'],
  ['03-morning', 'Morning brings the news.'],
  ['04-verdict', 'Every vote, counted live.'],
  ['05-over', 'Awards, the whole story, and the scores.'],
];

// ---------------------------------------------------------------- the server
function startServer() {
  const srv = spawn(process.execPath, [path.join(root, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE: 'off', TIME_SCALE: '0.2', PUBLIC_URL: SHOWN },
    stdio: 'ignore',
  });
  return srv;
}
async function post(route, body) {
  const r = await fetch(BASE + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json();
  if (d.error) throw new Error(`${route} ${body.type || ''}: ${d.error}`);
  return d;
}
// A phone that stays connected for the whole game.
function stayConnected(url) {
  const ctrl = new AbortController();
  fetch(BASE + url, { signal: ctrl.signal })
    .then(async (res) => { for await (const chunk of res.body) void chunk; })
    .catch(() => {});
  return () => ctrl.abort();
}
// The first update on an event stream, which is the current state.
async function firstView(url) {
  const res = await fetch(BASE + url);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return null;
      buf += dec.decode(value, { stream: true });
      const m = buf.match(/data: (.*)\n\n/);
      if (m) return JSON.parse(m[1]);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}
async function until(fn, what, ms = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(150);
  }
  throw new Error('Timed out waiting for ' + what);
}

// ---------------------------------------------------------------- the game
async function play(chrome) {
  const { room, key } = await post('/api/rooms', {});
  const host = (type, extra) => post('/api/host', { room, key, type, ...extra });
  const hostView = () => firstView(`/events/host?room=${room}&key=${key}`);
  const view = (p) => firstView(`/events/player?room=${room}&token=${p.token}`);
  const act = (p, type, extra) => post('/api/act', { room, token: p.token, type, ...extra });
  const turn = (p, role) => until(async () => { const v = await view(p); return v.turn && v.turn.role === role ? v : null; }, `${p.name}'s ${role} turn`);

  await host('settings', { settings: { mafia: 0, godfather: false, doctor: true, detective: true, jester: false, reveal: true, saves: true, openVotes: true, ghosts: false, timer: 180 } });
  const people = [];
  for (const name of CAST) people.push({ name, ...(await post('/api/join', { room, name })) });
  const hangUps = people.map((p) => stayConnected(`/events/player?room=${room}&token=${p.token}`));

  // The host screen stays open on a tablet for the whole game.
  const tablet = await chrome.page(TABLET);
  await tablet.goto(BASE + '/');
  await tablet.eval(`localStorage.setItem('mafia-host', ${JSON.stringify(JSON.stringify({ room, key }))})`);
  await tablet.goto(BASE + '/host');
  await tablet.click(4, 4); // the click a host makes so the browser lets it speak
  await sleep(1500);
  const hostShot = async (name) => { await sleep(900); await tablet.shot(out('raw', `ipad-${name}.png`)); console.log(`  ipad ${name}`); };

  // Each phone gets its own browser profile, so it holds its own seat.
  async function phoneShot(name, p, prep) {
    const phone = await chrome.page(PHONE);
    await phone.goto(BASE + '/');
    if (p) {
      await phone.eval(`localStorage.setItem('mafia-seat', ${JSON.stringify(JSON.stringify({ room, token: p.token }))})`);
      if (p.notes) await phone.eval(`localStorage.setItem('mafia-notes', ${JSON.stringify(JSON.stringify(p.notes))})`);
      await phone.goto(`${BASE}/${room}`);
    }
    await sleep(1400);
    if (prep) { await phone.eval(prep); await sleep(500); }
    await phone.shot(out('raw', `phone-${name}.png`));
    await phone.close();
    console.log(`  phone ${name}`);
  }

  await phoneShot('01-home', null);
  await hostShot('01-lobby');

  await host('start');
  for (const p of people) Object.assign(p, (({ id, role }) => ({ id, role }))((await view(p)).me));
  const by = (role) => people.filter((p) => p.role === role);
  const [mafA, mafB] = by('mafia');
  const doctor = by('doctor')[0];
  const detective = by('detective')[0];
  const [hero, victim1, victim2] = by('villager');
  if (!mafA || !mafB || !doctor || !detective || !victim2) throw new Error('unexpected role mix: ' + people.map((p) => p.role).join(', '));

  await phoneShot('02-role', mafA, `document.querySelector('[data-act=reveal]').click()`);
  for (const p of people) await act(p, 'ready');
  await host('begin-night');

  // Night 1: the Mafia agree on a target, the Doctor guards themself,
  // the Detective checks one of the Mafia.
  await turn(mafB, 'mafia');
  await act(mafB, 'pick', { target: victim1.id });
  await act(mafA, 'pick', { target: victim1.id });
  await sleep(300);
  await phoneShot('03-mafia', mafA);
  await hostShot('02-night');
  await act(mafA, 'confirm');
  await act(mafB, 'confirm');
  await turn(doctor, 'doctor');
  await act(doctor, 'confirm', { target: doctor.id });
  await turn(detective, 'detective');
  await act(detective, 'confirm', { target: mafA.id });
  await sleep(300);
  await phoneShot('04-detective', detective);
  await act(detective, 'done');

  await until(async () => { const v = await hostView(); return v.phase === 'morning' && v.morning.revealed; }, 'the morning reveal');
  await hostShot('03-morning');
  await host('start-day');
  await until(async () => (await hostView()).phase === 'day', 'the day');
  const { gameId } = await view(hero);
  hero.notes = { gameId, marks: { [mafA.id]: 'sus', [detective.id]: 'trust', [mafB.id]: 'sus' } };
  await phoneShot('05-day', hero);

  // Day 1: the town votes out the first of the Mafia.
  await host('start-vote');
  await until(async () => (await hostView()).phase === 'vote', 'the vote');
  await act(hero, 'vote', { target: mafA.id });
  await phoneShot('06-vote', hero);
  for (const p of people) {
    if (p === hero || p === victim1) continue;
    await act(p, 'vote', { target: p === mafA || p === mafB ? hero.id : mafA.id });
  }
  await until(async () => { const v = await hostView(); return v.phase === 'verdict' && v.verdict.revealed; }, 'the verdict');
  await hostShot('04-verdict');
  await host('next');

  // Night 2 and day 2: the Doctor saves the target, the town finds the last of the Mafia.
  await turn(mafB, 'mafia');
  await act(mafB, 'pick', { target: victim2.id });
  await act(mafB, 'confirm');
  await turn(doctor, 'doctor');
  await act(doctor, 'confirm', { target: victim2.id });
  await turn(detective, 'detective');
  await act(detective, 'confirm', { target: mafB.id });
  await act(detective, 'done');
  await until(async () => { const v = await hostView(); return v.phase === 'morning' && v.morning.revealed; }, 'the second morning');
  await host('start-day');
  await host('start-vote');
  for (const p of people) {
    if (p === victim1 || p === mafA) continue;
    await act(p, 'vote', { target: p === mafB ? hero.id : mafB.id });
  }
  await until(async () => (await hostView()).phase === 'verdict', 'the second count');
  await until(async () => { const v = await hostView(); return v.verdict && v.verdict.revealed; }, 'the second verdict');
  await host('next');
  await until(async () => (await hostView()).phase === 'over', 'the end of the game');
  await hostShot('05-over');
  await phoneShot('07-over', hero);
  await tablet.close();
  hangUps.forEach((h) => h());
}

// ---------------------------------------------------------------- captions
const FONTS = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bodoni+Moda:ital,opsz,wght@1,6..96,500..700&family=Courier+Prime:wght@700&display=block">';

// One store image: a caption over the screenshot, on the night sky.
function frameHTML({ width, height, shot, caption, radius, titleSize, pad }) {
  return `<!doctype html><html><head><meta charset="utf-8">${FONTS}<style>
    html, body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; }
    body {
      display: flex; flex-direction: column; align-items: center;
      background: radial-gradient(120% 70% at 50% -5%, #1e2f5c 0%, #0f1a33 45%, #0b1324 75%);
      color: #e7ebf3; box-sizing: border-box; padding: ${pad}px ${pad}px 0;
    }
    .cap { text-align: center; display: grid; gap: ${Math.round(titleSize * 0.35)}px; margin-bottom: ${Math.round(pad * 0.8)}px; }
    .kicker { margin: 0; font: 700 ${Math.round(titleSize * 0.36)}px 'Courier Prime', monospace; letter-spacing: 0.22em; text-transform: uppercase; color: #e8c26a; }
    .title { min-height: ${Math.ceil(titleSize * 1.08 * 2)}px; display: grid; place-items: center; }
    h1 { margin: 0; font: italic 600 ${titleSize}px/1.08 'Bodoni Moda', Georgia, serif; letter-spacing: -0.01em; text-wrap: balance; max-width: 16em; }
    .shot { flex: 1; min-height: 0; display: flex; justify-content: center; padding-bottom: ${pad}px; }
    .shot img { height: 100%; width: auto; border-radius: ${radius}px; border: 1px solid #2f4170; box-shadow: 0 ${pad / 2}px ${pad * 1.6}px rgba(0, 0, 0, 0.55); }
  </style></head><body>
    <div class="cap"><p class="kicker">Quiet Town</p><div class="title"><h1>${caption}</h1></div></div>
    <div class="shot"><img src="file://${shot}"></div>
  </body></html>`;
}

function featureHTML(shot) {
  return `<!doctype html><html><head><meta charset="utf-8">${FONTS}<style>
    html, body { margin: 0; width: 1024px; height: 500px; overflow: hidden; }
    body { position: relative; background: radial-gradient(90% 120% at 80% 0%, #1e2f5c 0%, #0f1a33 50%, #0b1324 80%); color: #e7ebf3; }
    .moon { position: absolute; left: 560px; top: -34px; }
    .text { position: absolute; left: 64px; top: 50%; transform: translateY(-50%); display: grid; gap: 14px; }
    .kicker { margin: 0; font: 700 15px 'Courier Prime', monospace; letter-spacing: 0.22em; text-transform: uppercase; color: #e8c26a; }
    h1 { margin: 0; font: italic 600 92px/0.95 'Bodoni Moda', Georgia, serif; }
    p.sub { margin: 0; font: italic 500 30px 'Bodoni Moda', Georgia, serif; color: #c9d1e3; }
    .phone { position: absolute; right: 70px; top: 46px; width: 236px; border-radius: 22px; border: 1px solid #2f4170; box-shadow: 0 24px 60px rgba(0, 0, 0, 0.6); }
  </style></head><body>
    <div class="moon">${art({ size: 270, frame: 'none', bar: false })}</div>
    <div class="text"><p class="kicker">A Mafia party game for 6 to 12</p><h1>Quiet Town</h1><p class="sub">Trust no one.</p></div>
    <img class="phone" src="file://${shot}">
  </body></html>`;
}

async function compose(chrome) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mafia-frames-'));
  const render = async (html, { width, height, scale }, file) => {
    const f = path.join(tmp, 'frame.html');
    fs.writeFileSync(f, html);
    const page = await chrome.page({ width, height, scale });
    await page.goto('file://' + f);
    await page.eval('Promise.all([...document.images].map((i) => i.decode())).then(() => true)');
    await page.shot(file);
    await page.close();
  };
  try {
    for (const [name, caption] of PHONE_SHOTS) {
      const shot = out('raw', `phone-${name}.png`);
      await render(frameHTML({ width: 440, height: 956, shot, caption, radius: 30, titleSize: 34, pad: 40 }), { width: 440, height: 956, scale: 3 }, out('app-store', 'iphone-6.9', `${name}.png`));
      await render(frameHTML({ width: 360, height: 640, shot, caption, radius: 20, titleSize: 25, pad: 26 }), { width: 360, height: 640, scale: 3 }, out('play', 'phone', `${name}.png`));
    }
    for (const [name, caption] of HOST_SHOTS) {
      const shot = out('raw', `ipad-${name}.png`);
      await render(frameHTML({ width: 1376, height: 1032, shot, caption, radius: 18, titleSize: 50, pad: 54 }), { width: 1376, height: 1032, scale: 2 }, out('app-store', 'ipad-13', `${name}.png`));
    }
    await render(featureHTML(out('raw', 'phone-03-mafia.png')), { width: 1024, height: 500, scale: 1 }, out('play', 'feature-graphic.png'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- main
(async () => {
  for (const dir of ['raw', 'app-store/iphone-6.9', 'app-store/ipad-13', 'play/phone']) fs.mkdirSync(out(dir), { recursive: true });
  const srv = startServer();
  const chrome = await launch();
  try {
    await until(() => fetch(BASE + '/healthz').then((r) => r.ok).catch(() => false), 'the server', 10000);
    if (!process.argv.includes('--captions-only')) {
      console.log(`Playing a scripted game (join address shown as ${SHOWN})...`);
      await play(chrome);
    }
    console.log('Adding captions...');
    await compose(chrome);
    console.log('\n  Done. Store images are in store/.');
    if (!process.env.MAFIA_SERVER) console.log('  The host screen shows play.example.com. Run again with MAFIA_SERVER set to the real address before uploading.');
  } finally {
    await chrome.close();
    srv.kill();
  }
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
