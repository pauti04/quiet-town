#!/usr/bin/env node
// Quiet Town (a Mafia party game) game server. No dependencies, Node 18+.
//
// One server holds many rooms. Each room has a 4-letter code and a secret host
// key; whoever created the room can drive its host screen from any device.
// Players join a room from their phone with the code. The same server works on
// a home Wi-Fi (run it on a laptop) or hosted on the internet for the mobile apps.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
// The public address when hosted, e.g. https://quiet-town.onrender.com. Render
// provides its own as RENDER_EXTERNAL_URL, so there it needs no setting.
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
// Shown on /privacy and /support when hosted publicly (the stores ask for a contact).
const SUPPORT_EMAIL = /^[^\s@<>"'&]+@[^\s@<>"'&]+\.[^\s@<>"'&]+$/.test(process.env.SUPPORT_EMAIL || '') ? process.env.SUPPORT_EMAIL : '';
const MIN_PLAYERS = Number(process.env.MIN_PLAYERS) || 6;
const MAX_PLAYERS = 12;
const MAX_ROOMS = Number(process.env.MAX_ROOMS) || 500;
const ROOM_TTL_MS = 12 * 3600 * 1000;
const TIME_SCALE = Number(process.env.TIME_SCALE) || 1; // tests run the pauses faster
const STATE_FILE = process.env.STATE_FILE === 'off' ? null : process.env.STATE_FILE || path.join(__dirname, '.mafia-state.json');
const FRESH = process.argv.includes('--fresh') || process.env.FRESH === '1';
const NIGHT_ORDER = ['mafia', 'doctor', 'detective'];

const ROLE_INFO = {
  mafia: { name: 'Mafia', team: 'mafia', step: 'mafia' },
  godfather: { name: 'Godfather', team: 'mafia', step: 'mafia' },
  doctor: { name: 'Doctor', team: 'town', step: 'doctor' },
  detective: { name: 'Detective', team: 'town', step: 'detective' },
  jester: { name: 'Jester', team: 'jester', step: null },
  villager: { name: 'Villager', team: 'town', step: null },
};
const teamOf = (p) => (p && ROLE_INFO[p.role] ? ROLE_INFO[p.role].team : null);
const isMafia = (p) => teamOf(p) === 'mafia';
const stepOf = (p) => (p && ROLE_INFO[p.role] ? ROLE_INFO[p.role].step : null);

// What the host says out loud at each step of the night.
const WAKE = {
  mafia: 'Mafia, open your eyes. Choose your target on your phones.',
  doctor: 'Doctor, open your eyes. Choose someone to save.',
  detective: 'Detective, open your eyes. Choose someone to investigate.',
};
const SLEEP = {
  mafia: 'The Mafia has chosen. Mafia, close your eyes.',
  doctor: 'The Doctor has chosen. Doctor, close your eyes.',
  detective: 'The Detective has their answer. Detective, close your eyes.',
};

// Narration with some variety, so the tenth night does not sound like the first.
const LINES = {
  nightfall: [
    'Night falls on the town. Everyone, close your eyes.',
    'The streetlights go dark. Everyone, close your eyes.',
    'The town goes quiet for the night. Everyone, close your eyes.',
    'Darkness settles over the rooftops. Everyone, close your eyes.',
  ],
  dawn: [
    'Everyone, wake up. The sun is rising over the town.',
    'Everyone, wake up. A rooster crows somewhere down the street.',
    'Everyone, wake up. Morning light creeps across the square.',
    'Everyone, wake up. The church bell rings in a new day.',
  ],
  death: [
    'Last night, {name} was killed.',
    '{name} did not wake up this morning.',
    'The town found {name} by the docks at dawn.',
    '{name} was found in the alley behind the bakery.',
    'Bad news. {name} is gone.',
  ],
  saved: [
    'The Mafia struck last night, but the Doctor got there in time. Nobody died.',
    'Someone was attacked in the night, and the Doctor saved them. Nobody died.',
  ],
  quiet: ['It was a quiet night. Nobody died.', 'Somehow, everyone made it through the night.'],
  day: [
    'Day {n}. Talk it over. Who is lying?',
    'Day {n}. Someone at this table is not who they say. Find them.',
    'Day {n}. The floor is open. Who do you suspect?',
  ],
  counting: ['The votes are in. Let us count them.', 'Phones down. Counting the votes.'],
  out: ['The town has voted out {name}.', 'The town has spoken. {name} is out.', '{name} is out of the game.'],
  accused: ['{name} has the most votes, and goes on trial.', 'The town points at {name}. {name} goes on trial.', 'Most of the town voted for {name}. {name} goes on trial.'],
  defense: ['{name}, you have thirty seconds. Make your case.', '{name}, the floor is yours for thirty seconds. Convince them.', '{name}, thirty seconds. Tell the town why they are wrong.'],
  judgment: ['Guilty or innocent? Everyone but {name}, vote on your phone.', 'The town decides. Guilty or innocent? Vote on your phone.'],
  weighing: ['The town has decided.', 'Phones down. The verdict is in.'],
  lastwords: ['{name}, any last words?', '{name}, you have a moment for last words.'],
};

// A trial: the accused defends themselves, the rest vote guilty or innocent,
// and anyone found guilty gets a few last words.
const DEFENSE_SECS = 30;
const LASTWORDS_SECS = 15;

const DEFAULT_SETTINGS = {
  mafia: 0, godfather: false, doctor: true, detective: true, jester: false,
  reveal: true, saves: true, openVotes: true, ghosts: false, timer: 180,
  trial: true, // the top name defends themselves before the town decides
  auto: true, // the host screen moves on by itself after each reveal
};

// Practice players fill empty seats and play on their own, for trying the game
// with fewer people (or alone).
const BOT_NAMES = ['Ava', 'Bruno', 'Cleo', 'Dario', 'Edie', 'Felix', 'Gia', 'Hugo', 'Ines', 'Jonah', 'Kira', 'Leo'];

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I
const randInt = (n) => crypto.randomInt(n);
const between = (lo, hi) => lo + randInt(hi - lo + 1);
function randomCode(taken) {
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_ALPHABET[randInt(CODE_ALPHABET.length)];
    if (!taken(c)) return c;
  }
}
const normCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);

function rolePhrase(role) {
  if (role === 'mafia') return 'Mafia';
  if (role === 'villager') return 'a Villager';
  return 'the ' + ROLE_INFO[role].name;
}
// Auto Mafia count: 1 at 6 players, 2 for 7 to 9, 3 for 10 or more.
const recommendedMafia = (n) => (n <= 6 ? 1 : n <= 9 ? 2 : 3);
const maxMafia = (n) => Math.max(1, Math.ceil(n / 2) - 1);

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function cleanName(raw) {
  return String(raw || '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16);
}

// ---------------------------------------------------------------- names
// Names are shown to everyone in the room (and read out by the narrator), so
// slurs and the worst swear words are turned away. The lists are stored in
// ROT13 so this file does not read as a list of insults; rot13() decodes them.
const rot13 = (s) => s.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 97 + 13) % 26) + 97));
// Blocked anywhere in a name, even inside a longer word. Only letter runs that
// do not turn up inside real names belong here.
const BLOCK_ANYWHERE = [
  'shpx', 'phag', 'avttre', 'avttn', 'snttbg', 'sntbg', 'ergneq', 'juber', 'chffl', 'ovgpu', 'nffubyr',
  'cravf', 'intvan', 'encvfg', 'cbeab', 'gjng', 'jnaxre', 'wvmm', 'uvgyre', 'fuvgurnq', 'ohyyfuvg',
  'zbgures', 'puhgvln', 'znqnepubq', 'znqrepubq', 'ourapubq', 'orurapubq', 'oubfqvxr',
  'oubfnqv', 'jrgonpx', 'genaal',
].map(rot13);
// Blocked only as a whole word, so that names like Kshitij, Cassandra,
// Hancock, Essex or Nazir still work.
const BLOCK_WORD = [
  'fuvg', 'fuvggl', 'nff', 'snt', 'fyhg', 'fyhgf', 'encr', 'pbpx', 'pbpxf', 'phz', 'frk', 'gvgf',
  'obbof', 'cvff', 'onfgneq', 'anmv', 'xxx', 'fcvp', 'puvax', 'tbbx', 'cnxv', 'tnaqh', 'qvyqb', 'xvxr',
  'jnax',
].map(rot13);
// A player called "Doctor" or "Host" would make the narration confusing.
const RESERVED = new Set(['mafia', 'godfather', 'doctor', 'detective', 'jester', 'villager', 'host', 'narrator', 'nobody', 'skip']);
const LOOKALIKE = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '!': 'i', '|': 'l', '+': 't' };
// "fuuuck" and "f u c k" should not slip through: each letter may repeat.
const stretchy = (w) => w.split('').map((c) => c + '+').join('');
const ANYWHERE_RE = new RegExp(BLOCK_ANYWHERE.map(stretchy).join('|'));
const WORD_RE = new RegExp(`^(?:${BLOCK_WORD.map(stretchy).join('|')})$`);

// Lowercase words with accents, look-alike digits and symbols folded away.
function nameWords(name) {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[0134578@$!|+]/g, (c) => LOOKALIKE[c])
    .split(/[^a-z]+/)
    .filter(Boolean);
}
// Two names that read the same ("Bob", "B0B", "b.o.b") share a key.
const nameKey = (name) => nameWords(name).join('');

function nameProblem(name) {
  const words = nameWords(name);
  const whole = words.join('');
  if (ANYWHERE_RE.test(whole) || WORD_RE.test(whole) || words.some((w) => WORD_RE.test(w))) {
    return 'That name is not allowed. Pick another one.';
  }
  if (RESERVED.has(whole)) return 'That name is part of the game. Pick another one.';
  return null;
}

function send(res, data) {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

// ================================================================ a room

function createRoom(code, saved) {
  const S = saved || {
    code,
    hostKey: crypto.randomBytes(16).toString('hex'),
    createdAt: Date.now(),
    lastActive: Date.now(),
    phase: 'lobby', // lobby | roles | night | morning | day | vote | verdict | trial | over
    players: [], // { id, name, token, code, role, alive, ready, out }
    nextId: 1,
    settings: { ...DEFAULT_SETTINGS },
    gameId: null,
    round: 0,
    night: null,
    lastProtected: null,
    morning: null,
    day: null,
    vote: null,
    verdict: null,
    trial: null,
    log: [],
    winner: null,
    recorded: false,
    scores: {}, // lowercased name -> { name, games, wins }
    gamesPlayed: 0,
    announce: { id: 0, text: '', cue: null },
    blocked: [], // { key, name }: names the host turned away for the life of the room
  };
  S.settings = { ...DEFAULT_SETTINGS, ...S.settings };
  S.blocked = S.blocked || [];
  // Names in other scripts have no Latin key; compare those as typed.
  const blockKey = (name) => nameKey(name) || name.toLowerCase();

  const timers = new Map();
  const botPlans = new Map(); // bot id -> key of the action it is about to take
  let auto = null; // { key, act, at }: the step the host screen takes by itself next
  let held = null; // key of an auto step the host put on hold
  const hostClients = new Set();
  const playerClients = new Map(); // token -> Set(res)
  const lastLine = {};

  function line(kind, vars = {}) {
    const pool = LINES[kind];
    let i = randInt(pool.length);
    if (pool.length > 1 && i === lastLine[kind]) i = (i + 1) % pool.length;
    lastLine[kind] = i;
    return pool[i].replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
  }

  function schedule(name, ms, fn) {
    clearTimeout(timers.get(name));
    timers.set(name, setTimeout(() => {
      timers.delete(name);
      fn();
      broadcast();
    }, ms * TIME_SCALE));
  }
  function cancel(name) {
    clearTimeout(timers.get(name));
    timers.delete(name);
  }
  function cancelAll() {
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    botPlans.clear();
    auto = null;
  }

  const byId = (id) => S.players.find((p) => p.id === id);
  const living = () => S.players.filter((p) => p.alive);

  function say(text, cue = null) {
    S.announce = { id: S.announce.id + 1, text, cue, at: Date.now() };
  }

  function mafiaCount() {
    const n = S.players.length;
    const want = S.settings.mafia || recommendedMafia(n);
    return Math.min(Math.max(1, want), maxMafia(n));
  }

  function roleList() {
    const n = S.players.length;
    const roles = [];
    const m = mafiaCount();
    if (S.settings.godfather) roles.push('godfather');
    while (roles.length < m) roles.push('mafia');
    if (S.settings.doctor) roles.push('doctor');
    if (S.settings.detective) roles.push('detective');
    if (S.settings.jester) roles.push('jester');
    while (roles.length < n) roles.push('villager');
    return roles.slice(0, n);
  }

  function checkWin() {
    const alive = living();
    const mafia = alive.filter(isMafia).length;
    if (mafia === 0) return 'town';
    if (mafia >= alive.length - mafia) return 'mafia';
    return null;
  }

  function winLine() {
    if (S.winner === 'town') return 'Every member of the Mafia is gone. The town wins.';
    if (S.winner === 'mafia') return 'The Mafia now matches the town. The Mafia wins.';
    if (S.winner === 'jester') return 'The town voted out the Jester. The Jester wins.';
    return '';
  }

  function isWinner(p) {
    if (!S.winner) return false;
    return S.winner === 'jester' ? p.role === 'jester' : teamOf(p) === S.winner;
  }

  function recordScores() {
    if (S.recorded || !S.winner) return;
    S.recorded = true;
    S.gamesPlayed += 1;
    for (const p of S.players) {
      if (p.bot) continue;
      const key = p.name.toLowerCase();
      const row = S.scores[key] || (S.scores[key] = { name: p.name, games: 0, wins: 0 });
      row.name = p.name;
      row.games += 1;
      if (isWinner(p)) row.wins += 1;
    }
  }

  // A death the town has not been told about yet stays hidden from every
  // screen until the narrator reveals it.
  function pendingReveal() {
    return (S.phase === 'morning' && S.morning && !S.morning.revealed) ||
      (S.phase === 'verdict' && S.verdict && !S.verdict.revealed);
  }
  function hiddenDeath() {
    if (S.phase === 'morning' && S.morning && !S.morning.revealed) return S.morning.killed;
    if (S.phase === 'verdict' && S.verdict && !S.verdict.revealed) return S.verdict.out;
    return null;
  }

  // -------------------------------------------------------------- flow

  function resetRound() {
    Object.assign(S, {
      round: 0, night: null, lastProtected: null, morning: null,
      day: null, vote: null, verdict: null, trial: null, log: [], winner: null, recorded: false,
    });
  }

  function dealRoles() {
    cancelAll();
    const roles = shuffle(roleList());
    S.players.forEach((p, i) => {
      p.role = roles[i];
      p.alive = true;
      p.ready = false;
      p.out = null;
    });
    resetRound();
    S.phase = 'roles';
    S.gameId = crypto.randomBytes(4).toString('hex');
    say('Roles are dealt. Look at your phone to see who you are, and keep it secret.', 'deal');
  }

  function backToLobby() {
    cancelAll();
    S.players.forEach((p) => {
      p.role = null;
      p.alive = true;
      p.ready = false;
      p.out = null;
    });
    resetRound();
    S.phase = 'lobby';
    S.gameId = null;
  }

  function stepsInGame() {
    return NIGHT_ORDER.filter((r) => S.players.some((p) => stepOf(p) === r));
  }

  function startNight() {
    S.round += 1;
    S.phase = 'night';
    S.trial = null;
    S.night = {
      step: 'falling', stepIdx: -1, acting: false, stepStartedAt: Date.now(),
      picks: {}, confirmed: {}, target: null, protect: null, inspect: null, done: [],
    };
    say(S.round === 1 ? line('nightfall') : `Night ${S.round}. ${line('nightfall')}`, 'night');
    schedule('night', 5500, () => beginStep(0));
  }

  function beginStep(idx) {
    const steps = stepsInGame();
    if (idx >= steps.length) {
      S.night.step = 'dawn';
      schedule('night', 2500, endNight);
      return;
    }
    const role = steps[idx];
    Object.assign(S.night, { step: role, stepIdx: idx, stepStartedAt: Date.now(), acting: true });
    say(WAKE[role], 'wake');
    const awake = living().filter((p) => stepOf(p) === role);
    // A role whose players are all out still gets called, then a believable
    // pause, so nobody can tell it is gone.
    if (awake.length === 0) schedule('night', between(8000, 13000), finishStep);
  }

  function finishStep() {
    const n = S.night;
    if (!n || !n.acting) return;
    n.acting = false;
    n.done.push(n.step);
    say(SLEEP[n.step], 'sleep');
    const next = n.stepIdx + 1;
    schedule('night', 4500, () => beginStep(next));
  }

  function resolveMafia() {
    const n = S.night;
    const counts = new Map();
    for (const target of Object.values(n.picks)) counts.set(target, (counts.get(target) || 0) + 1);
    let best = 0;
    let top = [];
    for (const [t, c] of counts) {
      if (c > best) { best = c; top = [t]; } else if (c === best) top.push(t);
    }
    // A split team: the Godfather's pick wins if it is among the tied names.
    const boss = living().find((p) => p.role === 'godfather');
    const bossPick = boss ? n.picks[boss.id] : undefined;
    if (top.length > 1 && bossPick != null && top.includes(bossPick)) n.target = bossPick;
    else n.target = top.length ? top[randInt(top.length)] : null;
    finishStep();
  }

  function endNight() {
    const n = S.night;
    const target = n.target;
    const saved = target != null && target === n.protect;
    let killed = null;
    if (target != null && !saved && byId(target)) {
      const v = byId(target);
      v.alive = false;
      v.out = { round: S.round, how: 'night' };
      killed = target;
    }
    S.lastProtected = n.protect;
    S.log.push({ kind: 'night', round: S.round, target, protect: n.protect, saved, killed, inspect: n.inspect });
    S.morning = { killed, saved, revealed: false };
    S.phase = 'morning';
    S.night = null;
    S.winner = checkWin();
    say(line('dawn'), 'dawn');
    schedule('reveal', 5200, revealMorning);
  }

  function revealMorning() {
    if (S.phase !== 'morning' || S.morning.revealed) return;
    S.morning.revealed = true;
    const { killed, saved } = S.morning;
    const v = killed != null ? byId(killed) : null;
    let text;
    let cue;
    if (v) {
      text = line('death', { name: v.name });
      if (S.settings.reveal) text += ` ${v.name} was ${rolePhrase(v.role)}.`;
      cue = 'death';
    } else if (saved && S.settings.saves) {
      text = line('saved');
      cue = 'save';
    } else {
      text = line('quiet');
      cue = 'quiet';
    }
    if (S.winner) {
      text += ' ' + winLine();
      cue = 'win';
      recordScores();
    }
    say(text, cue);
  }

  function startDay() {
    S.phase = 'day';
    const secs = S.settings.timer;
    S.day = { remaining: secs, running: secs > 0, endsAt: secs > 0 ? Date.now() + secs * 1000 : null, over: false, ready: {} };
    say(line('day', { n: S.round }), 'day');
    if (secs > 0) armDayTimer();
  }

  function armDayTimer() {
    const d = S.day;
    schedule('day', Math.max(0, d.endsAt - Date.now()) / TIME_SCALE, () => {
      if (S.phase !== 'day' || !S.day.running) return;
      Object.assign(S.day, { running: false, remaining: 0, endsAt: null, over: true });
      say("Time's up. Get ready to vote.", 'timeup');
    });
  }

  function dayLeft() {
    const d = S.day;
    if (!d) return 0;
    return d.running ? Math.max(0, Math.ceil((d.endsAt - Date.now()) / 1000)) : d.remaining;
  }

  function startVote() {
    cancel('day');
    S.phase = 'vote';
    S.vote = { ballots: {} };
    say('Time to vote. Pick a name on your phone, or skip.', 'vote');
  }

  function closeVote() {
    const ballots = S.vote.ballots;
    const tally = {};
    let skips = 0;
    for (const p of living()) {
      const b = ballots[p.id];
      if (b == null || b === -1) { skips += 1; continue; }
      tally[b] = (tally[b] || 0) + 1;
    }
    let best = 0;
    let top = [];
    for (const [id, c] of Object.entries(tally)) {
      if (c > best) { best = c; top = [Number(id)]; } else if (c === best) top.push(Number(id));
    }
    let out = null;
    let accused = null;
    let reason = '';
    // With trials on, the top name is only accused here; the trial decides.
    if (top.length === 1 && best > skips) {
      if (S.settings.trial) accused = top[0];
      else out = top[0];
    } else if (top.length > 1) reason = 'tie';
    else reason = 'skip';

    if (out != null) {
      const v = byId(out);
      v.alive = false;
      v.out = { round: S.round, how: 'vote' };
    }
    S.log.push({ kind: 'vote', round: S.round, out, accused, tally, skips, reason, ballots: { ...ballots } });
    S.verdict = { out, accused, tally, skips, reason, ballots: { ...ballots }, revealed: false };
    S.vote = null;
    S.phase = 'verdict';
    S.winner = out != null && byId(out).role === 'jester' ? 'jester' : checkWin();
    say(line('counting'), 'count');
    schedule('reveal', 4200, revealVerdict);
  }

  function revealVerdict() {
    if (S.phase !== 'verdict' || S.verdict.revealed) return;
    S.verdict.revealed = true;
    const { out, accused, reason } = S.verdict;
    if (accused != null) {
      say(line('accused', { name: byId(accused).name }), 'gavel');
      return;
    }
    if (out != null) {
      sayOut(byId(out));
      return;
    }
    let text = reason === 'tie' ? 'The vote is tied. Nobody leaves today.' : 'The town could not agree. Nobody leaves today.';
    let cue = 'quiet';
    if (S.winner) {
      text += ' ' + winLine();
      cue = 'win';
      recordScores();
    }
    say(text, cue);
  }

  // Someone leaves by the town's vote: the role (if shown), and the winner if that ends it.
  function sayOut(v) {
    let text = line('out', { name: v.name });
    let cue = 'death';
    if (S.settings.reveal || v.role === 'jester') text += ` ${v.name} was ${rolePhrase(v.role)}.`;
    if (S.winner) {
      text += ' ' + winLine();
      cue = 'win';
      recordScores();
    }
    say(text, cue);
  }

  // -------------------------------------------------------------- trial

  const judges = () => (S.trial ? living().filter((p) => p.id !== S.trial.accused) : []);
  const trialAt = (stage) => S.phase === 'trial' && S.trial && S.trial.stage === stage;
  const trialLeft = () => (S.trial && S.trial.endsAt ? Math.max(0, Math.ceil((S.trial.endsAt - Date.now()) / 1000)) : null);

  function startTrial() {
    const accused = S.verdict.accused;
    S.phase = 'trial';
    S.trial = { accused, stage: 'defense', endsAt: null, judgments: {}, guilty: 0, innocent: 0, convicted: null };
    say(line('defense', { name: byId(accused).name }), 'day');
    armTrialClock(DEFENSE_SECS);
  }

  // Defence and last words run on a clock; when it runs out the trial moves on.
  function armTrialClock(secs) {
    const t = S.trial;
    if (secs != null) t.endsAt = Date.now() + secs * 1000 * TIME_SCALE;
    const stage = t.stage;
    schedule('trial', Math.max(0, t.endsAt - Date.now()) / TIME_SCALE, () => {
      if (!trialAt(stage)) return;
      if (stage === 'defense') startJudgment();
      else finishTrial();
    });
  }

  function startJudgment() {
    cancel('trial');
    const t = S.trial;
    t.stage = 'judgment';
    t.endsAt = null;
    say(line('judgment', { name: byId(t.accused).name }), 'vote');
  }

  function judgmentComplete() {
    return judges().every((p) => S.trial.judgments[p.id]);
  }

  function countJudgment() {
    cancel('trial');
    const t = S.trial;
    let guilty = 0;
    let innocent = 0;
    for (const p of judges()) {
      if (t.judgments[p.id] === 'guilty') guilty += 1;
      else if (t.judgments[p.id] === 'innocent') innocent += 1;
    }
    // Guilty needs a clear majority of the votes cast; a tie spares them.
    Object.assign(t, { stage: 'counting', guilty, innocent, convicted: guilty > innocent });
    say(line('weighing'), 'count');
    schedule('trial', 4200, revealJudgment);
  }

  function trialRecord() {
    const t = S.trial;
    const entry = S.log.findLast((e) => e.kind === 'vote' && e.round === S.round);
    if (entry) entry.trial = { guilty: t.guilty, innocent: t.innocent, convicted: t.convicted, judgments: { ...t.judgments } };
    return entry;
  }

  function revealJudgment() {
    if (!trialAt('counting')) return;
    const t = S.trial;
    const name = byId(t.accused).name;
    if (t.convicted) {
      t.stage = 'lastwords';
      say(`Guilty, ${t.guilty} to ${t.innocent}. ${line('lastwords', { name })}`, 'gavel');
      armTrialClock(LASTWORDS_SECS);
      return;
    }
    t.stage = 'done';
    trialRecord();
    say(t.guilty === t.innocent
      ? `The town is split, ${t.guilty} to ${t.innocent}, so ${name} is spared. Nobody leaves today.`
      : `Innocent, ${t.innocent} to ${t.guilty}. The town spares ${name}. Nobody leaves today.`, 'save');
  }

  function finishTrial() {
    if (!trialAt('lastwords')) return;
    cancel('trial');
    const t = S.trial;
    const v = byId(t.accused);
    t.stage = 'done';
    t.endsAt = null;
    v.alive = false;
    v.out = { round: S.round, how: 'vote' };
    const entry = trialRecord();
    if (entry) entry.out = v.id;
    S.verdict.out = v.id;
    S.winner = v.role === 'jester' ? 'jester' : checkWin();
    sayOut(v);
  }

  // Re-arm timers after the server restarts mid-game.
  function resume() {
    cancelAll();
    switch (S.phase) {
      case 'night': {
        const n = S.night;
        if (!n) { S.round -= 1; startNight(); break; }
        if (n.step === 'falling') schedule('night', 3000, () => beginStep(0));
        else if (n.step === 'dawn') schedule('night', 1500, endNight);
        else if (n.acting) {
          const awake = living().filter((p) => stepOf(p) === n.step);
          if (!awake.length) schedule('night', between(6000, 10000), finishStep);
          else if (n.step === 'mafia' && awake.every((p) => n.confirmed[p.id])) resolveMafia();
        } else schedule('night', 3000, () => beginStep(n.stepIdx + 1));
        break;
      }
      case 'morning':
        if (!S.morning.revealed) schedule('reveal', 2500, revealMorning);
        break;
      case 'verdict':
        if (!S.verdict.revealed) schedule('reveal', 2500, revealVerdict);
        break;
      case 'trial': {
        const t = S.trial;
        if (!t) { S.phase = 'verdict'; break; }
        if (t.stage === 'defense' || t.stage === 'lastwords') armTrialClock();
        else if (t.stage === 'judgment' && judgmentComplete()) schedule('trial', 1500, () => { if (trialAt('judgment')) countJudgment(); });
        else if (t.stage === 'counting') schedule('trial', 2500, revealJudgment);
        break;
      }
      case 'day':
        if (S.day && S.day.running) armDayTimer();
        break;
      case 'vote':
        if (living().every((p) => S.vote.ballots[p.id] != null)) schedule('vote', 1500, () => { if (S.phase === 'vote') closeVote(); });
        break;
      default:
        break;
    }
    driveBots();
  }

  // -------------------------------------------------------------- pacing

  // With "Move on by itself" on, the host screen does not wait for a tap after
  // each reveal. It counts down, long enough for the narrator to finish, and
  // continues, so a host who is also playing can stay in their seat.
  const readTime = (text) => 1500 + String(text || '').length * 65;

  function autoPlan() {
    if (!S.settings.auto) return null;
    let plan = null;
    if (S.phase === 'roles' && S.players.length && S.players.every((p) => p.ready)) {
      plan = { act: 'begin-night', delay: 4000 };
    } else if (S.phase === 'morning' && S.morning && S.morning.revealed) {
      plan = { act: 'start-day', delay: readTime(S.announce.text) + (S.winner ? 2500 : 4500) };
    } else if (S.phase === 'day' && S.day && S.day.over) {
      plan = { act: 'start-vote', delay: readTime(S.announce.text) + 2000 };
    } else if (S.phase === 'verdict' && S.verdict && S.verdict.revealed) {
      plan = S.verdict.accused != null
        ? { act: 'start-trial', delay: readTime(S.announce.text) + 1500 }
        : { act: 'next', delay: readTime(S.announce.text) + (S.winner ? 2500 : 5000) };
    } else if (trialAt('done')) {
      plan = { act: 'next', delay: readTime(S.announce.text) + (S.winner ? 2500 : 5000) };
    }
    if (!plan) return null;
    plan.key = `${S.gameId}-${S.round}-${S.phase}-${plan.act}`;
    return plan.key === held ? null : plan;
  }

  function syncAuto() {
    const plan = autoPlan();
    if (!plan) {
      if (auto) { cancel('auto'); auto = null; }
      return;
    }
    if (auto && auto.key === plan.key) return;
    auto = { key: plan.key, act: plan.act, at: Date.now() + plan.delay * TIME_SCALE };
    schedule('auto', plan.delay, () => {
      const due = auto;
      auto = null;
      const still = autoPlan();
      if (due && still && still.key === due.key) hostAct({ type: due.act });
    });
  }

  // Everyone still in (practice players aside) has said they are ready to vote.
  function everyoneReadyToVote() {
    const people = living().filter((p) => !p.bot);
    return people.length > 0 && people.every((p) => S.day.ready[p.id]);
  }

  // -------------------------------------------------------------- practice players

  const pickFrom = (list) => (list.length ? list[randInt(list.length)] : null);

  // What a practice player does next, given the state right now. The key names
  // the decision, so a plan is only replaced when the situation changes.
  function botPlan(p) {
    const n = S.night;
    if (S.phase === 'roles' && !p.ready) return { key: `ready-${S.gameId}`, delay: between(1500, 4500), body: () => ({ type: 'ready' }) };
    if (S.phase === 'night' && n && n.acting && p.alive && n.step === stepOf(p)) {
      const base = `${S.gameId}-${S.round}-${n.step}`;
      if (n.step === 'mafia') {
        if (n.confirmed[p.id]) return null;
        const humans = living().filter((q) => isMafia(q) && !q.bot && q.id !== p.id);
        const humanPick = humans.map((q) => n.picks[q.id]).find((t) => t != null);
        const mine = n.picks[p.id];
        if (humanPick != null && mine !== humanPick) {
          return { key: `${base}-follow-${humanPick}`, delay: between(1200, 2500), body: () => ({ type: 'pick', target: humanPick }) };
        }
        if (mine == null) {
          return {
            key: `${base}-pick`,
            delay: between(2500, 6000),
            body: () => {
              const mate = Object.entries(n.picks).find(([by]) => Number(by) !== p.id);
              return { type: 'pick', target: mate ? mate[1] : pickFrom(living().filter((q) => !isMafia(q))).id };
            },
          };
        }
        // Lock in once every human teammate agrees (or has locked in something
        // else), so people steer the practice players rather than the reverse.
        if (humans.every((q) => n.picks[q.id] === mine || n.confirmed[q.id])) return { key: `${base}-confirm-${mine}`, delay: between(900, 2200), body: () => ({ type: 'confirm' }) };
        return null;
      }
      if (n.step === 'doctor') {
        return { key: `${base}-save`, delay: between(2500, 6000), body: () => ({ type: 'confirm', target: pickFrom(living().filter((q) => q.id !== S.lastProtected)).id }) };
      }
      if (n.step === 'detective') {
        if (!n.inspect) return { key: `${base}-check`, delay: between(2500, 6000), body: () => ({ type: 'confirm', target: pickFrom(living().filter((q) => q.id !== p.id)).id }) };
        return { key: `${base}-done`, delay: between(1500, 3000), body: () => ({ type: 'done' }) };
      }
    }
    if (S.phase === 'vote' && S.vote && p.alive && S.vote.ballots[p.id] == null) {
      return {
        key: `vote-${S.gameId}-${S.round}`,
        delay: between(3000, 9000),
        body: () => {
          if (randInt(10) === 0) return { type: 'vote', target: -1 };
          return { type: 'vote', target: pickFrom(living().filter((q) => q.id !== p.id)).id };
        },
      };
    }
    const t = S.trial;
    if (S.phase === 'trial' && t && p.alive) {
      const base = `trial-${S.gameId}-${S.round}`;
      // A practice player cannot talk, so it gives the floor back quickly.
      if (p.id === t.accused && (t.stage === 'defense' || t.stage === 'lastwords')) {
        const stage = t.stage;
        return { key: `${base}-${stage}`, delay: stage === 'defense' ? between(5000, 9000) : between(3000, 5000), body: () => ({ type: 'done-speaking', stage }) };
      }
      if (t.stage === 'judgment' && p.id !== t.accused && !t.judgments[p.id]) {
        return {
          key: `${base}-judge`,
          delay: between(2000, 6000),
          body: () => {
            // The Mafia shield their own and convict everyone else; the town leans guilty.
            const guilty = isMafia(p) ? !isMafia(byId(t.accused)) : randInt(10) < 6;
            return { type: 'judge', verdict: guilty ? 'guilty' : 'innocent' };
          },
        };
      }
    }
    return null;
  }

  function driveBots() {
    for (const p of S.players) {
      if (!p.bot) continue;
      const plan = botPlan(p);
      const name = 'bot-' + p.id;
      if (!plan) {
        if (botPlans.has(p.id)) { cancel(name); botPlans.delete(p.id); }
        continue;
      }
      if (botPlans.get(p.id) === plan.key) continue;
      botPlans.set(p.id, plan.key);
      schedule(name, plan.delay, () => {
        botPlans.delete(p.id);
        const now = p.bot && S.players.includes(p) ? botPlan(p) : null;
        if (now && now.key === plan.key) playerAct(p, now.body());
      });
    }
  }

  function addBot() {
    if (S.players.length >= MAX_PLAYERS) return { error: `The room is full at ${MAX_PLAYERS} players.` };
    const taken = new Set(S.players.map((q) => q.name.toLowerCase()));
    const name = BOT_NAMES.find((n) => !taken.has(n.toLowerCase()));
    if (!name) return { error: 'No more practice players available.' };
    S.players.push({
      id: S.nextId++, name, bot: true, token: crypto.randomBytes(16).toString('hex'),
      code: randomCode((c) => S.players.some((q) => q.code === c)),
      role: null, alive: true, ready: false, out: null,
    });
    return {};
  }

  // -------------------------------------------------------------- views

  function online(p) {
    if (p.bot) return true;
    const set = playerClients.get(p.token);
    return !!(set && set.size);
  }

  function publicPlayers() {
    const showAll = S.phase === 'over';
    const hid = hiddenDeath();
    return S.players.map((p) => {
      const masked = p.id === hid;
      const out = masked ? null : p.out;
      return {
        id: p.id,
        name: p.name,
        alive: p.alive || masked,
        online: online(p),
        bot: !!p.bot,
        out,
        role: showAll || (out && (S.settings.reveal || p.role === 'jester')) ? p.role : null,
        ready: S.phase === 'roles' ? p.ready : undefined,
      };
    });
  }

  function commonView() {
    const m = S.morning;
    const vd = S.verdict;
    return {
      room: S.code,
      phase: S.phase,
      round: S.round,
      gameId: S.gameId,
      players: publicPlayers(),
      settings: S.settings,
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      morning: m ? (m.revealed ? { killed: m.killed, saved: S.settings.saves ? m.saved : false, revealed: true } : { revealed: false }) : null,
      day: S.day ? { left: dayLeft(), running: S.day.running, over: S.day.over, total: S.settings.timer, ready: Object.keys(S.day.ready || {}).map(Number) } : null,
      voted: S.vote ? Object.keys(S.vote.ballots).map(Number) : null,
      verdict: vd ? (vd.revealed ? { out: vd.out, accused: vd.accused, tally: vd.tally, skips: vd.skips, reason: vd.reason, revealed: true } : { revealed: false }) : null,
      trial: S.phase === 'trial' && S.trial ? trialView() : null,
      winner: pendingReveal() ? null : S.winner,
      nightSteps: S.phase === 'night' ? stepsInGame() : null,
      nightStep: S.night ? S.night.step : null,
      nightDone: S.night ? S.night.done : null,
    };
  }

  // What every screen may know about the trial right now. The result stays
  // hidden until the narrator announces it.
  function trialView() {
    const t = S.trial;
    const known = t.stage === 'lastwords' || t.stage === 'done';
    return {
      accused: t.accused,
      stage: t.stage,
      left: trialLeft(),
      total: t.stage === 'defense' ? DEFENSE_SECS : t.stage === 'lastwords' ? LASTWORDS_SECS : null,
      judged: Object.keys(t.judgments).map(Number),
      judges: judges().length,
      result: known ? { guilty: t.guilty, innocent: t.innocent, convicted: t.convicted } : null,
    };
  }

  // Who voted for whom, and who said guilty, is only shared when the host chose open votes.
  function sharedLog() {
    if (S.settings.openVotes) return S.log;
    return S.log.map(({ ballots, trial, ...e }) => (trial ? { ...e, trial: { guilty: trial.guilty, innocent: trial.innocent, convicted: trial.convicted } } : e));
  }

  function scoreboard() {
    return Object.values(S.scores).sort((a, b) => b.wins - a.wins || a.games - b.games || a.name.localeCompare(b.name));
  }

  function countRoles(list) {
    const out = {};
    for (const r of list) out[r] = (out[r] || 0) + 1;
    return out;
  }

  function hostView() {
    const v = commonView();
    // The host screen animates the count, so it gets the tally before the result is announced.
    if (S.verdict) {
      v.verdict = {
        out: S.verdict.revealed ? S.verdict.out : null,
        accused: S.verdict.revealed ? S.verdict.accused : null,
        tally: S.verdict.tally, skips: S.verdict.skips, reason: S.verdict.reason, revealed: S.verdict.revealed,
      };
    }
    if (S.settings.openVotes && trialAt('done')) v.judgments = S.trial.judgments;
    return {
      ...v,
      announce: S.announce,
      codes: Object.fromEntries(S.players.map((p) => [p.id, p.code])),
      mafiaPlanned: S.players.length ? mafiaCount() : 0,
      recommendedMafia: recommendedMafia(Math.max(S.players.length, MIN_PLAYERS)),
      maxMafia: maxMafia(Math.max(S.players.length, MIN_PLAYERS)),
      roleList: S.players.length ? countRoles(roleList()) : null,
      stepAge: S.night ? Date.now() - S.night.stepStartedAt : 0,
      log: S.phase === 'over' ? sharedLog() : null,
      ballots: S.settings.openVotes && S.verdict && S.verdict.revealed ? S.verdict.ballots : null,
      scores: scoreboard(),
      gamesPlayed: S.gamesPlayed,
      join: joinInfo(S.code),
      blocked: S.blocked.map((b) => b.name),
      auto: auto ? { key: auto.key, act: auto.act, in: Math.max(0, auto.at - Date.now()) } : null,
    };
  }

  function playerView(p) {
    const v = commonView();
    const masked = hiddenDeath() === p.id;
    v.me = { id: p.id, name: p.name, code: p.code, role: p.role, alive: p.alive || masked, ready: p.ready, out: masked ? null : p.out };
    if (isMafia(p)) {
      v.team = S.players.filter((q) => isMafia(q) && q.id !== p.id).map((q) => ({ id: q.id, name: q.name, role: q.role, alive: q.alive || hiddenDeath() === q.id }));
    }
    if (p.role === 'detective') {
      v.findings = S.log.filter((e) => e.kind === 'night' && e.inspect).map((e) => ({ round: e.round, ...e.inspect }));
    }
    if (!v.me.alive && S.settings.ghosts && S.phase !== 'over') {
      v.ghost = S.players.map((q) => ({ id: q.id, role: q.role }));
    }
    const n = S.night;
    if (n && p.alive && n.acting && n.step === stepOf(p)) {
      const step = n.step;
      const turn = { role: step, options: [] };
      for (const q of living()) {
        let disabled = false;
        let note = '';
        if (step === 'mafia' && isMafia(q)) { disabled = true; note = q.id === p.id ? 'You' : 'Team'; }
        if (step === 'detective' && q.id === p.id) { disabled = true; note = 'You'; }
        if (step === 'doctor') {
          if (q.id === p.id) note = 'You';
          if (S.lastProtected === q.id) { disabled = true; note = 'Saved last night'; }
        }
        turn.options.push({ id: q.id, name: q.name, disabled, note });
      }
      if (step === 'mafia') {
        turn.picks = Object.entries(n.picks).map(([by, target]) => ({ by: Number(by), target, confirmed: !!n.confirmed[by] }));
        turn.mine = n.picks[p.id] ?? null;
        turn.confirmed = !!n.confirmed[p.id];
        turn.boss = p.role === 'godfather';
      } else if (step === 'doctor') {
        turn.mine = n.protect;
      } else if (step === 'detective') {
        turn.mine = n.inspect ? n.inspect.target : null;
        turn.result = n.inspect;
      }
      v.turn = turn;
    }
    if (S.vote && p.alive) v.myVote = S.vote.ballots[p.id] ?? null;
    if (trialAt('judgment') && p.alive && p.id !== S.trial.accused) v.myJudgment = S.trial.judgments[p.id] ?? null;
    if (S.phase === 'over') {
      v.log = sharedLog();
      v.scores = scoreboard();
    }
    return v;
  }

  // -------------------------------------------------------------- actions

  function join(body) {
    const name = cleanName(body.name);
    if (!name) return { error: 'Type your name first.' };
    if (S.phase !== 'lobby') return { error: 'This game has already started. If you were playing, ask the host for your rejoin code.' };
    if (S.players.length >= MAX_PLAYERS) return { error: `This room is full at ${MAX_PLAYERS} players.` };
    const problem = nameProblem(name);
    if (problem) return { error: problem };
    const key = blockKey(name);
    if (S.blocked.some((b) => b.key === key)) return { error: 'The host has asked for a different name. Pick another one.' };
    const taken = S.players.find((p) => blockKey(p.name) === key);
    if (taken) return { error: `Someone is already called ${taken.name}. Add an initial.` };
    const p = {
      id: S.nextId++, name, bot: false, token: crypto.randomBytes(16).toString('hex'),
      code: randomCode((c) => S.players.some((q) => q.code === c)),
      role: null, alive: true, ready: false, out: null,
    };
    S.players.push(p);
    return { token: p.token, room: S.code };
  }

  function rejoin(body) {
    const code = normCode(body.code);
    const p = S.players.find((q) => q.code === code);
    if (!p) return { error: 'That seat code does not match anyone in this room. Check it on the host screen.' };
    if (p.bot) {
      // A person takes over a practice player's seat.
      p.bot = false;
      cancel('bot-' + p.id);
      botPlans.delete(p.id);
    }
    return { token: p.token, name: p.name, room: S.code };
  }

  function playerAct(p, body) {
    const type = body.type;
    const target = body.target == null ? null : Number(body.target);
    const n = S.night;

    if (type === 'leave') {
      if (S.phase !== 'lobby') return { error: 'You can only leave from the lobby.' };
      S.players = S.players.filter((q) => q !== p);
      return {};
    }
    if (type === 'ready') {
      if (S.phase !== 'roles') return { error: 'Not now.' };
      p.ready = true;
      return {};
    }
    if (type === 'ready-vote') {
      // Tapped again, it takes the mark back. When every person still in is
      // ready, the vote opens without anyone going to the host screen.
      if (S.phase !== 'day' || !p.alive) return { error: 'Not now.' };
      S.day.ready = S.day.ready || {};
      if (S.day.ready[p.id]) delete S.day.ready[p.id];
      else S.day.ready[p.id] = true;
      if (everyoneReadyToVote()) startVote();
      return {};
    }
    if (type === 'vote') {
      if (S.phase !== 'vote' || !p.alive) return { error: 'You cannot vote right now.' };
      if (target !== -1 && !(byId(target) && byId(target).alive && target !== p.id)) return { error: 'Pick someone still in the game.' };
      S.vote.ballots[p.id] = target;
      if (living().every((q) => S.vote.ballots[q.id] != null)) schedule('vote', 1500, () => { if (S.phase === 'vote') closeVote(); });
      return {};
    }
    if (type === 'judge') {
      if (!trialAt('judgment') || !p.alive || p.id === S.trial.accused) return { error: 'You cannot vote right now.' };
      if (body.verdict !== 'guilty' && body.verdict !== 'innocent') return { error: 'Choose guilty or innocent.' };
      S.trial.judgments[p.id] = body.verdict;
      if (judgmentComplete()) schedule('trial', 1500, () => { if (trialAt('judgment')) countJudgment(); });
      return {};
    }
    if (type === 'done-speaking') {
      // The accused hands the floor back early. A late second tap is ignored.
      if (!S.trial || S.trial.accused !== p.id) return { error: 'Not now.' };
      if (body.stage !== S.trial.stage || !trialAt(body.stage)) return {};
      if (body.stage === 'defense') startJudgment();
      else if (body.stage === 'lastwords') finishTrial();
      return {};
    }

    // Night actions
    const step = stepOf(p);
    if (!n || !n.acting || n.step !== step || !p.alive) return { error: 'It is not your turn.' };
    const valid = (id) => {
      const q = byId(id);
      if (!q || !q.alive) return false;
      if (step === 'mafia' && isMafia(q)) return false;
      if (step === 'detective' && q.id === p.id) return false;
      if (step === 'doctor' && S.lastProtected === q.id) return false;
      return true;
    };

    if (step === 'mafia') {
      if (type === 'pick') {
        if (n.confirmed[p.id]) return { error: 'You already locked in.' };
        if (!valid(target)) return { error: 'You cannot pick that player.' };
        n.picks[p.id] = target;
        return {};
      }
      if (type === 'confirm') {
        if (n.picks[p.id] == null) return { error: 'Pick a target first.' };
        if (n.confirmed[p.id]) return {};
        n.confirmed[p.id] = true;
        const team = living().filter(isMafia);
        if (team.every((q) => n.confirmed[q.id])) resolveMafia();
        return {};
      }
    }
    if (step === 'doctor' && type === 'confirm') {
      if (!valid(target)) return { error: 'You cannot protect that player.' };
      n.protect = target;
      finishStep();
      return {};
    }
    if (step === 'detective') {
      if (type === 'confirm') {
        if (n.inspect) return { error: 'You already investigated tonight.' };
        if (!valid(target)) return { error: 'You cannot investigate that player.' };
        // The Godfather passes as innocent.
        n.inspect = { target, isMafia: byId(target).role === 'mafia' };
        return {};
      }
      if (type === 'done') {
        if (!n.inspect) return { error: 'Investigate someone first.' };
        finishStep();
        return {};
      }
    }
    return { error: 'That action is not available.' };
  }

  function hostAct(body) {
    switch (body.type) {
      case 'settings': {
        if (S.phase !== 'lobby') return { error: 'Change settings in the lobby.' };
        const s = body.settings || {};
        const st = S.settings;
        if ('mafia' in s) st.mafia = Math.max(0, Math.min(6, Number(s.mafia) || 0));
        for (const k of ['godfather', 'doctor', 'detective', 'jester', 'reveal', 'saves', 'openVotes', 'ghosts', 'trial', 'auto']) if (k in s) st[k] = !!s[k];
        if ('timer' in s) st.timer = [0, 60, 120, 180, 300, 420].includes(Number(s.timer)) ? Number(s.timer) : 180;
        return {};
      }
      case 'add-bot':
        if (S.phase !== 'lobby') return { error: 'Add practice players in the lobby.' };
        return addBot();
      case 'fill-bots': {
        if (S.phase !== 'lobby') return { error: 'Add practice players in the lobby.' };
        while (S.players.length < MIN_PLAYERS) {
          const r = addBot();
          if (r.error) return r;
        }
        return {};
      }
      case 'kick': {
        if (S.phase !== 'lobby') return { error: 'Remove players from the lobby.' };
        const p = byId(Number(body.id));
        if (!p) return {};
        S.players = S.players.filter((q) => q !== p);
        // Blocking keeps the name out of this room until the host allows it again.
        if (body.block && !p.bot) {
          const key = blockKey(p.name);
          if (!S.blocked.some((b) => b.key === key)) S.blocked.push({ key, name: p.name });
        }
        return {};
      }
      case 'unblock':
        S.blocked = S.blocked.filter((b) => b.name !== body.name);
        return {};
      case 'start': {
        if (S.phase !== 'lobby') return { error: 'The game already started.' };
        const n = S.players.length;
        if (n < MIN_PLAYERS) return { error: `You need at least ${MIN_PLAYERS} players.` };
        const specials = mafiaCount() + S.settings.doctor + S.settings.detective + S.settings.jester;
        if (specials > n) return { error: 'There are more special roles than players.' };
        dealRoles();
        return {};
      }
      case 'begin-night':
        if (S.phase !== 'roles') return { error: 'Not now.' };
        startNight();
        return {};
      case 'skip-step': {
        const n = S.night;
        if (!n || !n.acting) return { error: 'Nothing to skip.' };
        if (n.step === 'mafia') resolveMafia();
        else finishStep();
        return {};
      }
      case 'start-day':
        if (S.phase !== 'morning') return { error: 'Not now.' };
        if (!S.morning.revealed) return { error: 'Wait for the narrator to finish.' };
        if (S.winner) S.phase = 'over';
        else startDay();
        return {};
      case 'timer': {
        if (S.phase !== 'day') return { error: 'No timer running.' };
        const d = S.day;
        if (body.op === 'toggle') {
          if (d.running) {
            d.remaining = dayLeft();
            d.running = false;
            d.endsAt = null;
            cancel('day');
          } else {
            if (d.remaining <= 0) d.remaining = S.settings.timer || 180;
            d.running = true;
            d.over = false;
            d.endsAt = Date.now() + d.remaining * 1000;
            armDayTimer();
          }
        } else if (body.op === 'add') {
          if (d.running) { d.endsAt += 60000; armDayTimer(); } else { d.remaining += 60; d.over = false; }
        }
        return {};
      }
      case 'start-vote':
        if (S.phase !== 'day') return { error: 'Not now.' };
        startVote();
        return {};
      case 'hold':
        // Stop the countdown for this step; the host moves on with the button.
        if (auto) { held = auto.key; cancel('auto'); auto = null; }
        return {};
      case 'close-vote':
        if (S.phase !== 'vote') return { error: 'No vote is open.' };
        cancel('vote');
        closeVote();
        return {};
      case 'start-trial':
        if (S.phase !== 'verdict' || !S.verdict.revealed || S.verdict.accused == null) return { error: 'Not now.' };
        startTrial();
        return {};
      case 'trial-next':
        // The host cuts the defence or last words short, or closes the trial vote.
        if (trialAt('defense')) startJudgment();
        else if (trialAt('judgment')) countJudgment();
        else if (trialAt('lastwords')) finishTrial();
        else return { error: 'Not now.' };
        return {};
      case 'next':
        if (S.phase === 'verdict') {
          if (!S.verdict.revealed) return { error: 'Wait for the count to finish.' };
          if (S.verdict.accused != null) return { error: 'Start the trial first.' };
        } else if (!trialAt('done')) return { error: 'Not now.' };
        if (S.winner) S.phase = 'over';
        else startNight();
        return {};
      case 'again':
        if (S.players.length < MIN_PLAYERS) return { error: `You need at least ${MIN_PLAYERS} players.` };
        dealRoles();
        return {};
      case 'lobby':
      case 'end':
        backToLobby();
        return {};
      case 'reset-scores':
        S.scores = {};
        S.gamesPlayed = 0;
        return {};
      case 'repeat':
        say(S.announce.text, S.announce.cue);
        return {};
      case 'hello':
        return { ok: true };
      default:
        return { error: 'Unknown action.' };
    }
  }

  // -------------------------------------------------------------- network

  let queued = false;
  function broadcastHost() {
    if (!hostClients.size) return;
    const hv = hostView();
    for (const res of hostClients) send(res, hv);
  }
  function broadcast() {
    S.lastActive = Date.now();
    persist();
    driveBots();
    syncAuto();
    if (queued) return;
    queued = true;
    setImmediate(() => {
      queued = false;
      broadcastHost();
      for (const [token, set] of playerClients) {
        const p = S.players.find((q) => q.token === token);
        const view = p ? playerView(p) : { room: S.code, phase: S.phase, gone: true };
        for (const res of set) send(res, view);
      }
    });
  }

  function attachHost(req, res) {
    hostClients.add(res);
    send(res, hostView());
    req.on('close', () => hostClients.delete(res));
  }

  function attachPlayer(req, res, token) {
    if (!playerClients.has(token)) playerClients.set(token, new Set());
    playerClients.get(token).add(res);
    const p = S.players.find((q) => q.token === token);
    send(res, p ? playerView(p) : { room: S.code, phase: S.phase, gone: true });
    broadcast(); // the host sees the player come online
    req.on('close', () => {
      const set = playerClients.get(token);
      if (set) {
        set.delete(res);
        if (!set.size) playerClients.delete(token);
      }
      broadcast();
    });
  }

  function tick() {
    if ((S.phase === 'day' && S.day && S.day.running) || (S.phase === 'night' && S.night && S.night.acting) || (S.phase === 'trial' && S.trial && S.trial.endsAt)) broadcastHost();
  }

  function ping() {
    for (const res of hostClients) res.write(': ping\n\n');
    for (const set of playerClients.values()) for (const res of set) res.write(': ping\n\n');
  }

  function connections() {
    let n = hostClients.size;
    for (const set of playerClients.values()) n += set.size;
    return n;
  }

  function close() {
    cancelAll();
    for (const res of hostClients) res.end();
    for (const set of playerClients.values()) for (const res of set) res.end();
  }

  return {
    code: S.code, S, join, rejoin, playerAct, hostAct, attachHost, attachPlayer,
    broadcast, tick, ping, resume, connections, close,
    playerByToken: (t) => S.players.find((q) => q.token === t),
  };
}

// ================================================================ rooms

const rooms = new Map();

function newRoom() {
  const code = randomCode((c) => rooms.has(c));
  const room = createRoom(code);
  rooms.set(code, room);
  persist();
  return room;
}

let persistTimer = null;
const snapshot = () => JSON.stringify({ v: 3, savedAt: Date.now(), rooms: [...rooms.values()].map((r) => r.S) });

function persist() {
  if (!STATE_FILE) return;
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const tmp = STATE_FILE + '.tmp';
    fs.writeFile(tmp, snapshot(), (err) => {
      if (!err) fs.rename(tmp, STATE_FILE, () => {});
    });
  }, 200);
}

function restore() {
  if (!STATE_FILE || FRESH) return 0;
  try {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (saved.v !== 3) return 0;
    for (const s of saved.rooms) {
      if (Date.now() - (s.lastActive || 0) > ROOM_TTL_MS) continue;
      const room = createRoom(s.code, s);
      rooms.set(s.code, room);
      room.resume();
    }
    return rooms.size;
  } catch {
    return 0;
  }
}

setInterval(() => { for (const r of rooms.values()) r.tick(); }, 1000);
setInterval(() => { for (const r of rooms.values()) r.ping(); }, 15000);
// Forget rooms nobody has touched for half a day.
setInterval(() => {
  for (const [code, r] of rooms) {
    if (Date.now() - r.S.lastActive > ROOM_TTL_MS && r.connections() === 0) {
      r.close();
      rooms.delete(code);
    }
  }
  // Drop addresses once they no longer count toward the room limit.
  for (const [ip, times] of createdBy) {
    if (!times.some((t) => Date.now() - t < 3600 * 1000)) createdBy.delete(ip);
  }
  persist();
}, 10 * 60 * 1000);

// Light limit on room creation per address, for when the server is public.
const createdBy = new Map();
function mayCreateRoom(ip) {
  const now = Date.now();
  const recent = (createdBy.get(ip) || []).filter((t) => now - t < 3600 * 1000);
  if (recent.length >= 30) return false;
  recent.push(now);
  createdBy.set(ip, recent);
  return true;
}

// ================================================================ http

function lanAddress() {
  const candidates = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const priv = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      candidates.push({ name, address: a.address, score: (priv ? 2 : 0) + (/^(en|eth|wlan|wl)/.test(name) ? 1 : 0) });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.length ? candidates[0].address : 'localhost';
}

function baseUrl() {
  return PUBLIC_URL || `http://${lanAddress()}:${PORT}`;
}

function joinInfo(code) {
  const base = baseUrl();
  return { url: `${base}/${code}`, base, host: base.replace(/^https?:\/\//, ''), room: code };
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
const STATIC = new Set([
  'app.css', 'fonts.css', 'shared.js', 'qr.js', 'config.js', 'manifest.webmanifest',
  'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable.png', 'apple-touch-icon.png',
]);

function serveFile(res, file) {
  const full = path.join(PUBLIC_DIR, file);
  if (!full.startsWith(PUBLIC_DIR)) { res.writeHead(404); return res.end(); }
  fs.readFile(full, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    // Font files never change under the same name; everything else may change on any restart.
    const cache = file.startsWith('fonts/') ? 'public, max-age=604800' : 'no-store';
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': cache });
    res.end(buf);
  });
}

// The privacy and support pages, with the contact line filled in.
function servePage(res, file) {
  fs.readFile(path.join(PUBLIC_DIR, file), 'utf8', (err, html) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    const contact = SUPPORT_EMAIL
      ? `Email <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>. We reply within a few days.`
      : 'Ask the person who runs this game server.';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html.replace('<!--contact-->', contact));
  });
}

function readJson(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 8192) req.destroy();
    });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); }
    });
  });
}

// The mobile apps load the pages from inside the app and call this server
// from another origin, so the API and event streams allow any origin. Nothing
// relies on cookies: players and hosts carry their own keys.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS });
  res.end(JSON.stringify(data));
}

function openStream(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...CORS,
  });
  res.write('retry: 1500\n\n');
}

const clientIp = (req) => (process.env.TRUST_PROXY || process.env.RENDER ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '') || req.socket.remoteAddress || '';

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const route = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    return res.end();
  }

  if (req.method === 'GET') {
    if (route === '/host') return serveFile(res, 'host.html');
    if (route === '/privacy' || route === '/support') return servePage(res, route.slice(1) + '.html');
    // /ABCD opens the join screen for room ABCD; /r/ABCD-K7PD rejoins a seat.
    if (route === '/' || route === '/play' || /^\/[A-Za-z0-9]{4}$/.test(route) || /^\/r\/[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/.test(route)) {
      return serveFile(res, 'play.html');
    }
    if (STATIC.has(route.slice(1))) return serveFile(res, route.slice(1));
    if (/^\/fonts\/[a-z0-9-]+\.(woff2|txt)$/.test(route)) return serveFile(res, route.slice(1));
    if (route === '/healthz') return json(res, 200, { ok: true, rooms: rooms.size });
    if (route === '/api/lobby') {
      // On a home network there is usually one room; offer it so phones do not
      // need to type the code. A public server never lists rooms.
      if (PUBLIC_URL) return json(res, 200, { room: null });
      const open = [...rooms.values()].filter((r) => r.S.phase === 'lobby' && r.connections() > 0);
      return json(res, 200, { room: open.length === 1 ? open[0].code : null });
    }
    if (route === '/events/host') {
      const room = rooms.get(normCode(url.searchParams.get('room')));
      if (!room || url.searchParams.get('key') !== room.S.hostKey) return json(res, 404, { error: 'No such room, or the host key does not match.' });
      openStream(res);
      return room.attachHost(req, res);
    }
    if (route === '/events/player') {
      const room = rooms.get(normCode(url.searchParams.get('room')));
      openStream(res);
      if (!room) {
        send(res, { gone: true, noRoom: true });
        return res.end();
      }
      return room.attachPlayer(req, res, url.searchParams.get('token') || '');
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }

  if (req.method === 'POST') {
    const body = await readJson(req);
    if (route === '/api/rooms') {
      if (rooms.size >= MAX_ROOMS) return json(res, 503, { error: 'The server is full right now. Try again in a few minutes.' });
      if (!mayCreateRoom(clientIp(req))) return json(res, 429, { error: 'Too many new rooms from this network. Try again later.' });
      const room = newRoom();
      return json(res, 200, { room: room.code, key: room.S.hostKey });
    }
    const room = rooms.get(normCode(body.room));
    if (!room) return json(res, 404, { error: 'There is no room with that code. Check it on the host screen.', noRoom: true });
    let result;
    if (route === '/api/join') {
      result = room.join(body);
    } else if (route === '/api/rejoin') {
      result = room.rejoin(body);
    } else if (route === '/api/act') {
      const p = room.playerByToken(body.token);
      result = p ? room.playerAct(p, body) : { error: 'You are not in this game. Join again from the start screen.', gone: true };
    } else if (route === '/api/host') {
      if (body.key !== room.S.hostKey) return json(res, 403, { error: 'Only the host of this room can do that.' });
      result = room.hostAct(body);
    } else {
      return json(res, 404, { error: 'Not found' });
    }
    room.broadcast();
    return json(res, result.error ? 400 : 200, result);
  }

  res.writeHead(405, CORS);
  res.end();
});

const restored = restore();

// Save every room before the server stops (Ctrl+C here, or a redeploy when
// hosted), so games carry on when it starts again.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (STATE_FILE) {
      try {
        fs.writeFileSync(STATE_FILE + '.exit', snapshot());
        fs.renameSync(STATE_FILE + '.exit', STATE_FILE);
      } catch (err) {
        console.error('  Could not save the rooms:', err.message);
      }
    }
    process.exit(0);
  });
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  Port ${PORT} is already in use. Is Quiet Town already running?`);
    console.error('  Close the other copy, or start on another port: PORT=4000 npm start\n');
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  Quiet Town is running.');
  console.log('');
  console.log(`  Host screen:  http://localhost:${PORT}/host   (any device can host: ${baseUrl()}/host)`);
  console.log(`  Players join: ${baseUrl()}`);
  console.log('');
  if (!PUBLIC_URL) console.log('  Phones must be on the same Wi-Fi as this computer.');
  const live = [...rooms.values()].filter((r) => r.S.phase !== 'lobby');
  if (restored) {
    console.log(`  Restored ${restored} room(s) from last time${live.length ? `, ${live.length} with a game in progress` : ''}. Phones reconnect on their own.`);
    console.log('  To start clean instead: npm start -- --fresh');
  }
  console.log('');
});
