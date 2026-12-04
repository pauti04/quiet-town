// Plays 40 full Quiet Town games with simulated phones against a real copy of
// the server (port 3101, pauses sped up), and checks:
//  - the night calling order and that each step closes before the next opens
//  - that no phone sees a role, a death or a winner before it should
//  - that every win is legitimate and the Godfather fools the Detective
//  - rejoining by seat code, host keys, routes, and restoring rooms after a restart
//  - hands-free play: moving on by itself, Ready to vote on the phones, and Hold
//  - trials: defence, guilty or innocent, last words, and that a tie spares
// Usage: npm test
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const SERVER = path.join(__dirname, '..', 'server.js');
const PORT = 3101;
const MAIN = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const MAFIA_ROLES = ['mafia', 'godfather'];
const DEFAULTS = { mafia: 0, godfather: false, doctor: true, detective: true, jester: false, reveal: true, saves: true, openVotes: true, ghosts: false, timer: 0, trial: false, auto: false };

function startServer(port, env = {}) {
  const srv = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), TIME_SCALE: '0.04', STATE_FILE: 'off', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.err = '';
  srv.stderr.on('data', (d) => { srv.err += d; });
  return srv;
}
async function waitUp(base) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(base + '/healthz');
      if (r.ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error('server did not start at ' + base);
}

function stream(url, onView) {
  const ctrl = new AbortController();
  (async () => {
    const res = await fetch(url, { signal: ctrl.signal });
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const line = block.split('\n').find((l) => l.startsWith('data: '));
        if (line) onView(JSON.parse(line.slice(6)));
      }
    }
  })().catch(() => {});
  return () => ctrl.abort();
}

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  d.status = r.status;
  return d;
}

const problems = [];
function fail(msg) {
  problems.push(msg);
  console.log('  PROBLEM:', msg);
}

// A room on a given server, driven with its host key.
function roomClient(base, R) {
  return {
    ...R,
    base,
    host: (type, extra) => post(base + '/api/host', { room: R.room, key: R.key, type, ...extra }),
    hostStream: (fn) => stream(`${base}/events/host?room=${R.room}&key=${R.key}`, fn),
    playerStream: (token, fn) => stream(`${base}/events/player?room=${R.room}&token=${token}`, fn),
    join: (name) => post(base + '/api/join', { room: R.room, name }),
    act: (token, type, extra) => post(base + '/api/act', { room: R.room, token, type, ...extra }),
    async snapshot() {
      let v = null;
      const stop = this.hostStream((x) => { v = x; });
      for (let i = 0; i < 80 && !v; i++) await sleep(25);
      stop();
      return v;
    },
  };
}
async function createRoom(base) {
  const r = await post(base + '/api/rooms', {});
  if (!r.room || !r.key) throw new Error('could not create a room: ' + JSON.stringify(r));
  return roomClient(base, { room: r.room, key: r.key });
}

async function playGame(R, names, settings, opts = {}) {
  await R.host('lobby');
  const before = await R.snapshot();
  for (const p of before.players) await R.host('kick', { id: p.id });
  const set = await R.host('settings', { settings });
  if (set.error) fail('settings: ' + set.error);

  const bots = [];
  for (const name of names) {
    const r = await R.join(name);
    if (r.error) fail(`join ${name}: ${r.error}`);
    bots.push({ name, token: r.token, view: null, busy: false });
  }
  // Practice players, run by the server, fill the rest of the table.
  if (opts.fill) {
    const r = await R.host('fill-bots');
    if (r.error) fail('fill-bots: ' + r.error);
  }
  const seats = opts.fill ? Math.max(names.length, 6) : names.length;

  const announcements = [];
  let lastAnnounce = -1;
  let done = null;
  let hostBusy = false;
  const handled = new Set();
  const skipped = new Set();
  let timerChecked = false;
  let timerAdded = false;
  let sawCountdown = false;
  let holdChecked = false;

  async function botAct(bot, type, extra) {
    bot.busy = true;
    const r = await R.act(bot.token, type, extra);
    if (r.error) fail(`${bot.name} ${type}: ${r.error}`);
    // Let the broadcast for this action land, then act on the newest view,
    // the way a phone re-renders with the latest state after each tap.
    await sleep(60);
    bot.busy = false;
    if (bot.missed) {
      bot.missed = false;
      onBot(bot, bot.view);
    }
  }

  function check(bot, v) {
    const me = v.me;
    if (v.phase !== 'over') {
      for (const p of v.players) {
        if (p.role && !(p.out && (settings.reveal || p.role === 'jester'))) fail(`${bot.name} can see ${p.name}'s role during ${v.phase}`);
      }
      if (v.team && !MAFIA_ROLES.includes(me.role)) fail(`${bot.name} got a team list without being Mafia`);
      if (v.findings && me.role !== 'detective') fail(`${bot.name} got detective findings`);
      if (v.ghost && (me.alive || !settings.ghosts)) fail(`${bot.name} got the ghost view while it should not`);
      if (settings.ghosts && !me.alive && !v.ghost) fail(`${bot.name} is out but has no ghost view`);
    }
    if (v.phase === 'morning' && v.morning && !v.morning.revealed) {
      if ('killed' in v.morning) fail(`${bot.name} sees the night result before the reveal`);
      if (v.players.some((p) => p.out && p.out.round === v.round && p.out.how === 'night')) fail(`${bot.name} sees a death before the reveal`);
      if (v.winner) fail(`${bot.name} sees the winner before the reveal`);
    }
    if (v.phase === 'verdict' && v.verdict && !v.verdict.revealed) {
      if ('out' in v.verdict) fail(`${bot.name} sees the verdict before the count`);
      if (v.players.some((p) => p.out && p.out.round === v.round && p.out.how === 'vote')) fail(`${bot.name} sees who was voted out before the count`);
    }
    if (v.phase === 'over' && !settings.openVotes && (v.log || []).some((e) => e.ballots || (e.trial && e.trial.judgments))) fail(`${bot.name} got secret ballots in the game log`);
    if (v.judgments) fail(`${bot.name} can see how others judged`);
    if (v.phase === 'trial') {
      const t = v.trial;
      if (!settings.trial) fail('a trial ran with trials turned off');
      if (['defense', 'judgment', 'counting'].includes(t.stage) && t.result) fail(`${bot.name} sees the trial result before it is announced`);
      const acc = v.players.find((p) => p.id === t.accused);
      if (t.stage !== 'done' && (!acc || !acc.alive)) fail('the accused is shown as out before the trial ends');
    }
  }

  function onBot(bot, v) {
    bot.view = v;
    if (bot.busy) { bot.missed = true; return; }
    if (!v.me) return;
    check(bot, v);
    const me = v.me;
    if (v.phase === 'roles' && !me.ready) return void botAct(bot, 'ready');
    if (v.phase === 'night' && v.turn) {
      const t = v.turn;
      const ok = t.options.filter((o) => !o.disabled);
      if (t.role === 'mafia') {
        // teammates converge on the first teammate's pick when there is one
        if (t.mine == null) {
          const prior = t.picks.find((x) => x.by !== me.id);
          return void botAct(bot, 'pick', { target: prior ? prior.target : pick(ok).id });
        }
        if (!t.confirmed) return void botAct(bot, 'confirm');
      }
      if (t.role === 'doctor') return void botAct(bot, 'confirm', { target: pick(ok).id });
      if (t.role === 'detective' && !opts.lazyDetective) {
        if (!t.result) return void botAct(bot, 'confirm', { target: pick(ok).id });
        return void botAct(bot, 'done');
      }
    }
    if (v.phase === 'day' && opts.handsFree && me.alive && !(v.day.ready || []).includes(me.id)) return void botAct(bot, 'ready-vote');
    if (v.phase === 'trial' && v.trial) {
      const t = v.trial;
      // The accused sometimes hands the floor back, and sometimes talks until the clock runs out.
      const turn = `${v.gameId}-${v.round}-${t.stage}`;
      if (t.accused === me.id && (t.stage === 'defense' || t.stage === 'lastwords') && bot.spoke !== turn) {
        bot.spoke = turn;
        if (Math.random() < 0.5) return void botAct(bot, 'done-speaking', { stage: t.stage });
        return;
      }
      if (t.stage === 'judgment' && me.alive && t.accused !== me.id && v.myJudgment == null) {
        return void botAct(bot, 'judge', { verdict: Math.random() < 0.6 ? 'guilty' : 'innocent' });
      }
      if (t.stage === 'judgment' && t.accused === me.id && 'myJudgment' in v) fail('the accused was offered a vote in their own trial');
    }
    if (v.phase === 'vote' && me.alive && v.myVote == null) {
      const others = v.players.filter((p) => p.alive && p.id !== me.id);
      const target = Math.random() < 0.12 ? -1 : pick(others).id;
      return void botAct(bot, 'vote', { target });
    }
  }

  const stops = bots.map((b) => R.playerStream(b.token, (v) => onBot(b, v)));

  async function hostAct(type, extra, allowError) {
    hostBusy = true;
    await sleep(40);
    const r = await R.host(type, extra);
    if (r.error && !allowError) fail(`host ${type}: ${r.error}`);
    hostBusy = false;
  }

  const once = (key, fn) => {
    if (handled.has(key)) return;
    handled.add(key);
    fn();
  };

  const stopHost = R.hostStream((v) => {
    if (v.announce && v.announce.id !== lastAnnounce) {
      lastAnnounce = v.announce.id;
      announcements.push({ phase: v.phase, round: v.round, text: v.announce.text });
    }
    if (v.phase === 'morning' && !v.morning.revealed && 'killed' in v.morning) fail('host sees the night result before the reveal');
    if (v.phase === 'verdict' && !v.verdict.revealed && (v.verdict.out != null || v.verdict.accused != null)) fail('host sees the verdict before the count');
    if (v.judgments && !settings.openVotes) fail('host sees secret trial votes');
    if (v.phase === 'trial' && v.trial.stage !== 'done' && v.trial.stage !== 'lastwords' && v.trial.result) fail('host sees the trial result before it is announced');
    if (opts.handsFree && v.phase === 'over' && !done) done = v;
    if (hostBusy) return;
    const k = `${v.phase}-${v.round}`;
    if (opts.handsFree) {
      // The host only deals. Everything after runs by itself, except one Hold.
      if (v.auto) sawCountdown = true;
      if (v.phase === 'lobby' && v.players.length === seats) once(k, () => hostAct('start'));
      else if (v.phase === 'verdict' && v.verdict.revealed && v.auto && !holdChecked) {
        holdChecked = true;
        hostAct('hold').then(async () => {
          await sleep(900);
          const now = await R.snapshot();
          if (now.phase !== 'verdict') fail('the game moved on after the host pressed Hold');
          if (now.auto) fail('a countdown is still showing after Hold');
          hostAct(now.verdict.accused != null ? 'start-trial' : 'next');
        });
      }
      return;
    }
    if (v.phase === 'lobby' && v.players.length === seats) once(k, () => hostAct('start'));
    else if (v.phase === 'roles' && v.players.every((p) => p.ready)) once(k, () => hostAct('begin-night'));
    else if (v.phase === 'night' && opts.lazyDetective && v.nightStep === 'detective' && !v.nightDone.includes('detective') && !skipped.has(v.round)) {
      skipped.add(v.round);
      setTimeout(() => hostAct('skip-step', {}, true), 200);
    } else if (v.phase === 'morning' && v.morning.revealed) once(k, () => hostAct('start-day'));
    else if (v.phase === 'day') {
      if (settings.timer && !timerAdded) {
        timerAdded = true;
        hostAct('timer', { op: 'add' });
      } else if (settings.timer && !timerChecked) {
        if (v.day.left > settings.timer) {
          timerChecked = true;
          once(k, () => hostAct('start-vote'));
        }
      } else once(k, () => hostAct('start-vote'));
    } else if (v.phase === 'verdict' && v.verdict.revealed) once(k, () => hostAct(v.verdict.accused != null ? 'start-trial' : 'next'));
    else if (v.phase === 'trial' && v.trial.stage === 'done') once(k, () => hostAct('next'));
    else if (v.phase === 'over' && !done) done = v;
  });

  const t0 = Date.now();
  while (!done && Date.now() - t0 < 120000) await sleep(100);
  stops.forEach((s) => s());
  stopHost();
  if (!done) { fail(`game with ${names.length} players never finished`); return null; }
  if (settings.timer && !timerChecked) fail('adding a minute to the discussion timer did not show');
  if (opts.handsFree && !sawCountdown) fail('the host screen never showed a countdown');
  if (opts.handsFree && !holdChecked && done.round > 1) fail('never got to try Hold');

  // Night calling order, from the announcements.
  const order = ['Mafia, open', 'Doctor, open', 'Detective, open'];
  const steps = ['mafia', 'doctor', 'detective'];
  const stepOf = (r) => (MAFIA_ROLES.includes(r) ? 'mafia' : r);
  const inGame = order.filter((o, i) => done.players.some((p) => stepOf(p.role) === steps[i]));
  const byNight = {};
  for (const a of announcements) {
    const o = order.find((x) => a.text.startsWith(x));
    if (o) (byNight[a.round] = byNight[a.round] || []).push(o);
  }
  for (const [round, seq] of Object.entries(byNight)) {
    if (JSON.stringify(seq) !== JSON.stringify(inGame)) fail(`night ${round} called ${seq.join(' > ')} instead of ${inGame.join(' > ')}`);
  }
  for (let i = 0; i < announcements.length; i++) {
    const a = announcements[i].text;
    const role = ['Mafia', 'Doctor', 'Detective'].find((r) => a.startsWith(`${r}, open`));
    if (!role) continue;
    const next = announcements[i + 1] && announcements[i + 1].text;
    if (!next || !next.includes(`${role}, close your eyes`)) fail(`after "${a}" came "${next}"`);
  }

  // Win sanity, counting the Godfather as Mafia.
  const roleOf = (id) => done.players.find((p) => p.id === id).role;
  const alive = done.players.filter((p) => p.alive);
  const m = alive.filter((p) => MAFIA_ROLES.includes(p.role)).length;
  if (done.winner === 'town' && m !== 0) fail('town won with Mafia alive');
  if (done.winner === 'mafia' && m < alive.length - m) fail('mafia won while outnumbered');
  if (done.winner === 'jester' && !done.log.some((e) => e.kind === 'vote' && e.out != null && roleOf(e.out) === 'jester')) fail('jester won without being voted out');
  let fooled = 0;
  for (const e of done.log) {
    if (e.kind !== 'night' || !e.inspect) continue;
    const r = roleOf(e.inspect.target);
    if (e.inspect.isMafia !== (r === 'mafia')) fail(`detective result for a ${r} was ${e.inspect.isMafia}`);
    if (r === 'godfather') fooled += 1;
  }
  if (opts.lazyDetective && done.log.some((e) => e.kind === 'night' && e.inspect)) fail('skipped detective still investigated');
  if (!settings.openVotes && done.log.some((e) => e.ballots)) fail('host got secret ballots in the game log');
  let trials = 0;
  for (const e of done.log.filter((x) => x.kind === 'vote')) {
    if (!settings.trial) {
      if (e.accused != null || e.trial) fail('a vote went to trial with trials off');
      continue;
    }
    if (e.out != null && e.accused == null) fail('someone was voted out without a trial');
    if (e.accused == null) continue;
    const tr = e.trial;
    if (!tr) { if (done.round !== e.round || done.winner == null) fail(`day ${e.round} trial never finished`); continue; }
    trials += 1;
    if (tr.convicted !== tr.guilty > tr.innocent) fail(`trial on day ${e.round}: ${tr.guilty} guilty to ${tr.innocent} innocent came out ${tr.convicted ? 'guilty' : 'innocent'}`);
    if (tr.convicted ? e.out !== e.accused : e.out != null) fail(`trial on day ${e.round} did not match who left`);
    if (settings.openVotes && tr.judgments && tr.judgments[e.accused]) fail('the accused judged their own trial');
  }

  const roles = {};
  done.players.forEach((p) => { roles[p.role] = (roles[p.role] || 0) + 1; });
  if (opts.fill && done.players.filter((p) => p.bot).length !== seats - names.length) fail('practice players were not marked as practice');
  return { winner: done.winner, nights: done.round, roles, announcements, bots, fooled, trials, players: done.players };
}

async function edgeChecks(base) {
  const R = await createRoom(base);
  const dupe1 = await R.join('Zed');
  const dupe2 = await R.join('zed');
  if (!dupe1.token) fail('first join of Zed failed');
  if (!dupe2.error) fail('duplicate name accepted');
  const blank = await R.join('   ');
  if (!blank.error) fail('blank name accepted');
  await R.join('<img src=x>');
  const bad = await R.act('nope', 'vote', { target: 1 });
  if (!bad.error) fail('unknown token accepted');
  const v = await R.snapshot();
  const evil = v.players.find((p) => /img/.test(p.name));
  if (evil && /[<>]/.test(evil.name)) fail('angle brackets kept in a name');
  if (v.players.some((p) => 'token' in p)) fail('host view leaks player tokens');
  const early = await R.host('start');
  if (!early.error) fail('game started with too few players');

  const wrongKey = await post(base + '/api/host', { room: R.room, key: 'nope', type: 'start' });
  if (wrongKey.status !== 403) fail('a wrong host key was accepted');
  const hostStream = await fetch(`${base}/events/host?room=${R.room}&key=nope`);
  if (hostStream.status !== 404) fail('host stream opened with a wrong key');
  const noRoom = await post(base + '/api/join', { room: 'QQQQ', name: 'Amy' });
  if (!noRoom.noRoom) fail('joining a missing room did not say so');
  const badCode = await post(base + '/api/rejoin', { room: R.room, code: 'ZZZZ' });
  if (!badCode.error) fail('a wrong seat code was accepted');
  const hello = await R.host('hello');
  if (!hello.ok) fail('host hello failed');

  for (const [route, want] of [['/host', 'Quiet Town · Host'], ['/' + R.room, 'Take a seat'], [`/r/${R.room}-ABCD`, 'Take a seat'], ['/', 'Trust no one']]) {
    const html = await fetch(base + route).then((r) => r.text());
    if (!html.includes(want)) fail(`${route} did not serve the right page`);
  }
  for (const f of ['/app.css', '/shared.js', '/config.js', '/icon.svg', '/manifest.webmanifest']) {
    const r = await fetch(base + f);
    if (r.status !== 200) fail(`${f} returned ${r.status}`);
  }
  const pre = await fetch(base + '/api/join', { method: 'OPTIONS' });
  if (pre.status !== 204 || pre.headers.get('access-control-allow-origin') !== '*') fail('CORS preflight is not open for the apps');

  console.log(`\nEdge cases: duplicate -> ${dupe2.error} | blank -> ${blank.error} | html name stored as: ${evil && evil.name} | early start -> ${early.error} | wrong key -> ${wrongKey.status} | missing room -> ${noRoom.status}`);
}

// The name filter, and the host removing and blocking a name.
async function namesCheck(base) {
  const R = await createRoom(base);
  const refused = [];
  for (const n of ['F u c k', 'sh1t', 'Biiitch', 'a.s.s', 'Doctor', 'HOST']) {
    const r = await R.join(n);
    if (r.token) fail(`the name "${n}" was let in`);
    else refused.push(`${n} (${r.error})`);
  }
  for (const n of ['Kshitij', 'Hancock', 'Nazir', 'Cassandra', 'राहुल']) {
    const r = await R.join(n);
    if (!r.token) fail(`the name "${n}" was turned away: ${r.error}`);
  }
  const lookalike = await R.join('K5hitij');
  if (lookalike.token) fail('a look-alike of a name already in the room was let in');

  let v = await R.snapshot();
  const target = v.players.find((p) => p.name === 'Hancock');
  await R.host('kick', { id: target.id, block: true });
  v = await R.snapshot();
  if (v.players.some((p) => p.name === 'Hancock')) fail('a removed player is still in the room');
  if (!v.blocked.includes('Hancock')) fail('the blocked name is not listed for the host');
  const back = await R.join('HANC0CK');
  if (back.token) fail('a blocked name got back in with different spelling');
  await R.host('unblock', { name: 'Hancock' });
  const again = await R.join('Hancock');
  if (!again.token) fail('a name allowed again was still turned away');

  await R.host('add-bot');
  v = await R.snapshot();
  const bot = v.players.find((p) => p.bot);
  await R.host('kick', { id: bot.id, block: true });
  v = await R.snapshot();
  if (v.blocked.length) fail('removing a practice player blocked its name');
  console.log(`Names: turned away ${refused.length} of 6 bad or reserved names, e.g. ${refused.slice(0, 2).join('; ')}. Block, look-alike and allow-again all behave.`);
}

async function practiceCheck(R) {
  const v = await R.snapshot();
  const botNames = v.players.filter((p) => p.bot).map((p) => p.name.toLowerCase());
  if (v.scores.some((s) => botNames.includes(s.name.toLowerCase()))) fail('practice players were counted in the scores');
  if (v.scores.length !== 2) fail(`scoreboard has ${v.scores.length} people instead of the 2 real players`);
  // A late arrival takes over a practice player's seat with its seat code.
  const bot = v.players.find((p) => p.bot);
  const r = await post(R.base + '/api/rejoin', { room: R.room, code: v.codes[bot.id] });
  if (!r.token || r.name !== bot.name) { fail('could not take over a practice player'); return; }
  const after = await R.snapshot();
  if (after.players.find((p) => p.id === bot.id).bot) fail('a taken-over seat is still marked as practice');
  else console.log(`Take over: a phone took ${bot.name}'s practice seat with code ${v.codes[bot.id]}.`);
  const add = await R.host('add-bot');
  if (!add.error) fail('added a practice player in the middle of a game');
}

async function rejoinCheck(R, bots) {
  const v = await R.snapshot();
  const bot = bots[0];
  const id = bot.view.me.id;
  const r = await post(R.base + '/api/rejoin', { room: R.room, code: v.codes[id].toLowerCase() });
  if (r.token !== bot.token) fail('rejoining with a seat code did not return the same seat');
  else console.log(`Rejoin: ${bot.name} got their seat back with code ${v.codes[id]}.`);
}

async function persistenceCheck() {
  const file = path.join(os.tmpdir(), `mafia-night-test-${process.pid}.json`);
  const port = 3102;
  const base = `http://127.0.0.1:${port}`;
  let srv = startServer(port, { STATE_FILE: file });
  try {
    await waitUp(base);
    const R = await createRoom(base);
    const tokens = [];
    for (const n of ['Ana', 'Bo', 'Cy', 'Di', 'Ed', 'Fy']) tokens.push((await R.join(n)).token);
    await R.host('start');
    await sleep(600); // saves are debounced
    srv.kill();
    await sleep(300);
    srv = startServer(port, { STATE_FILE: file });
    await waitUp(base);
    const v = await R.snapshot();
    if (!v) { fail('room was not restored after a restart'); return; }
    if (v.phase !== 'roles' || v.players.length !== 6) fail(`restored room is in ${v.phase} with ${v.players.length} players`);
    let pv = null;
    const stop = R.playerStream(tokens[2], (x) => { pv = x; });
    for (let i = 0; i < 80 && !pv; i++) await sleep(25);
    stop();
    if (!pv || !pv.me || pv.me.name !== 'Cy' || !pv.me.role) fail('a phone could not pick up its seat after a restart');
    else console.log(`Restart: room ${R.room} came back in the ${v.phase} phase, and Cy is still ${pv.me.role}.`);
  } finally {
    srv.kill();
    for (const f of [file, file + '.tmp']) try { fs.unlinkSync(f); } catch {}
  }
}

(async () => {
  const srv = startServer(PORT);
  await waitUp(MAIN);

  const NAMES = ['Asha', 'Ben', 'Carla', 'Dev', 'Elif', 'Femi', 'Gus', 'Hana', 'Ivo', 'Jun', 'Kemi', 'Lior'];
  const runs = [
    [6, {}, {}, 'classic'],
    [7, { reveal: false, openVotes: false }, {}, 'secret roles, secret votes'],
    [9, { jester: true, ghosts: true }, {}, 'jester, ghosts'],
    [12, { jester: true, godfather: true }, {}, 'godfather, jester'],
    [8, { mafia: 2, doctor: false }, { lazyDetective: true }, 'no doctor, detective skipped by host'],
    [10, { godfather: true, saves: false, timer: 120 }, {}, 'godfather, timer'],
    [2, { trial: true }, { fill: true }, '2 people and 4 practice players, trials'],
    [6, { auto: true, trial: true }, { handsFree: true }, 'hands-free with trials: moves on by itself, phones start the vote'],
    [7, { trial: true }, {}, 'trials'],
    [9, { trial: true, jester: true, openVotes: false, reveal: false }, {}, 'trials, jester, secret votes and roles'],
  ];
  const rooms = [];
  for (let i = 0; i < runs.length; i++) rooms.push(await createRoom(MAIN));
  const tally = {};
  let first = null;
  let fooled = 0;
  let trials = 0;
  for (let rep = 0; rep < 4; rep++) {
    for (let i = 0; i < runs.length; i++) {
      const [n, s, opts, label] = runs[i];
      const r = await playGame(rooms[i], NAMES.slice(0, n), { ...DEFAULTS, ...s }, opts);
      if (!r) continue;
      if (!first) first = r;
      fooled += r.fooled;
      trials += r.trials;
      tally[r.winner] = (tally[r.winner] || 0) + 1;
      console.log(`${String(opts.fill ? Math.max(n, 6) : n).padStart(2)} players (${label}): ${r.winner} wins after ${r.nights} night(s). Roles ${JSON.stringify(r.roles)}`);
      if (rep === 0 && i === 0) await rejoinCheck(rooms[i], r.bots);
    }
  }
  await practiceCheck(rooms[runs.findIndex((r) => r[2].fill)]);
  const scores = (await rooms[0].snapshot()).scores;
  const games = scores.length ? Math.max(...scores.map((s) => s.games)) : 0;
  if (games !== 4) fail(`scoreboard counted ${games} games instead of 4`);

  console.log('\nWinners across games:', JSON.stringify(tally));
  console.log(`The Godfather fooled the Detective ${fooled} time(s).`);
  console.log(`Trials held: ${trials}.`);
  if (!trials) fail('no trial was ever held');
  console.log(`Scoreboard after 4 games in one room: ${scores.slice(0, 3).map((s) => `${s.name} ${s.wins}/${s.games}`).join(', ')}`);
  console.log('\nSample narration from the first game:');
  first.announcements.slice(0, 14).forEach((a) => console.log(`  [${a.phase}] ${a.text}`));

  await edgeChecks(MAIN);
  await namesCheck(MAIN);
  await persistenceCheck();

  console.log(problems.length ? `\n${problems.length} PROBLEM(S) FOUND` : '\nNo problems found.');
  if (srv.err) console.log('Server stderr:\n' + srv.err);
  srv.kill();
  process.exit(problems.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
