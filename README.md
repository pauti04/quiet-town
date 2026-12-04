# Quiet Town

A Mafia party game for 6 to 12 players. (On the App Store it is "Quiet Town:
Mafia Party Game"; the code lives in this `mafia-night` folder.) One screen is the host: it shows the
table, plays the night sounds and reads every step out loud. Everyone else plays
on their own phone, where they see their secret role and make their picks.

No install step and no accounts. It needs Node 18 or newer. For a game at home,
every phone has to be on the same Wi-Fi as the computer running it; nothing else
needs the internet (the QR codes are drawn locally and the fonts are bundled).

For the iOS app and the App Store, see [docs/PUBLISHING.md](docs/PUBLISHING.md).

## Start a game

```bash
cd mafia-night
npm start
```

The terminal prints two addresses:

- **Host screen**, for the computer: `http://localhost:3000/host` (or open
  `http://localhost:3000` and tap Host a game). Use Chrome or Safari, turn the
  volume up, and click once anywhere on the page so the browser lets it play
  sound. The host screen makes a room with a 4-letter code.
- **Join link**, for phones: shown as a QR code, the room code and a typed
  address on the host screen, for example `http://192.168.1.20:3000`. Scanning
  goes straight to the join form. The typed address opens the home screen,
  which on a home network already shows the open room. Copy link (and Share,
  on devices that have it) sends the link to a group chat.

The host screen also works on a phone or tablet, so you can host without a
laptop as long as something runs the server.

The first time you run it, macOS may ask whether Node can accept incoming network
connections. Click Allow, or phones will not be able to connect.

## Play anywhere, free (Render)

**Live at https://quiet-town.onrender.com** (host screen at `/host`).

To play without a laptop on the same Wi-Fi, the server runs on Render's free
plan, from this repository. `render.yaml` holds the settings. To set it up
again from scratch:

1. Sign up at render.com with your GitHub account.
2. New > Blueprint, pick this repository, enter a support email when asked
   (it is shown on the privacy and support pages), and apply.
3. After a few minutes the game is at `https://quiet-town.onrender.com` (Render
   adds a suffix if that name is taken). Open `/host` on the host device;
   players scan the QR code or open the address.

On the free plan the server sleeps after 15 minutes with nobody connected and
takes about a minute to wake, so open the host screen a minute before people
arrive. While a game is on, the host screen and phones check in every few
minutes to keep it awake. Rooms live in memory, so a sleep or a redeploy forgets
them: the host screen then makes a new room, and phones join again with the new
code. Every push to `main` redeploys.

On iPhone, Safari's Share > Add to Home Screen gives the game an icon and a full
screen, like an app.

## How a round goes

1. **Lobby.** Players scan the QR code and type their name. Each phone shows a
   4-letter seat code for getting back in later. The host can remove people
   (and block a name for the night) and change the settings, then deals roles
   (Space works too).
2. **Roles.** Each phone shows a face-down card. Players tap to see their role and
   then tap I'm ready. Night 1 falls a few seconds after the last one is ready.
3. **Night.** Bells, crickets and a low hum play while the host speaks each step
   and waits for that role to finish on their phone:
   - "Mafia, open your eyes." The Mafia pick a target together, seeing each
     other's picks live. When everyone has locked in, the host says "The Mafia
     has chosen" and moves on. If the team splits evenly, the Godfather decides.
   - "Doctor, open your eyes." The Doctor saves one player.
   - "Detective, open your eyes." The Detective checks one player and sees
     "Mafia" or "not Mafia" on their phone.

   If a role's player is already out, the host still calls it and pauses for a
   few seconds, so nobody can tell from the timing.
4. **Morning.** The sun comes up, the narrator builds a moment of suspense, then
   reveals who was killed, who the Doctor saved, or that nobody died.
5. **Day.** Discussion, with a countdown on the host screen and on every phone.
   Players can mark private hunches (Suspect or Trust) next to each name. When
   they are done talking, each player taps Ready to vote; once everyone still in
   is ready (or the timer runs out), the vote opens and every phone buzzes.
6. **Vote.** Everyone still in votes on their phone, or skips. The vote closes
   once everyone has voted. The host screen counts the votes with a heartbeat and
   animated bars, then announces the result and who voted for whom. A tie, or
   more skips than votes, means nobody leaves.
7. **Trial.** The player with the most votes goes on trial. They get 30 seconds
   to make their case out loud (they can tap I'm done to finish early). Then
   everyone else votes guilty or innocent on their phone. Guilty needs more
   votes than innocent, so a tie spares them. Anyone found guilty gets 15
   seconds of last words before they are out and their role is revealed. Turn
   trials off in the lobby to have the most votes go straight out.

Between steps the host screen moves on by itself: the gold button fills up
while the narrator finishes, then the next step starts. Press Hold next to it
to stop the countdown for that step (for a longer chat, or a snack break) and
press the button when you are ready. Turn this off in the lobby with "Move on by
itself" if you would rather the host press every step.

The game ends when the Mafia are all out (town wins), when the Mafia match the
rest of the players (Mafia wins), or when the town votes out the Jester (Jester
wins). The end screen shows every role, awards (Sharpest eye, Most suspected,
Life saver, On the case), the night-by-night story and the scores for the
evening.

## Practice players

Short of people, or want to learn the game alone? In the lobby, tap **Add a
practice player** or **Fill to 6 with practice players**. Practice players are
run by the server: they get ready, take their night turns, and vote on their
own, with a few seconds of thinking each time. If a real person shares the Mafia
with them, they follow that person's pick. On trial they hand the floor back
after a few seconds (they cannot talk), and as judges the Mafia protect their
own.

Someone who arrives late can take over a practice player, role and all: tap
**Take over** next to that player on the host screen and scan the code with
their phone. Practice players never appear in the scores.

## Roles

| Role      | Team         | What they do                                                                 |
|-----------|--------------|------------------------------------------------------------------------------|
| Mafia     | Mafia        | Choose someone to kill each night. Know who their teammates are.            |
| Godfather | Mafia        | Optional. Leads the Mafia, breaks their ties, and looks innocent to the Detective. |
| Doctor    | Town         | Save one player each night, not the same one two nights in a row.           |
| Detective | Town         | Learn each night whether one player is Mafia.                               |
| Villager  | Town         | No night power. Find the Mafia and vote them out.                           |
| Jester    | On their own | Optional. Wins alone by getting voted out during the day.                   |

Mafia count on Auto: 1 for 6 players, 2 for 7 to 9, and 3 for 10 to 12,
counting the Godfather. You can set 1 to 4 in the lobby instead.

## Settings in the lobby

- Mafia count, Godfather, Doctor, Detective and Jester
- Reveal a player's role when they are out (off keeps everyone guessing)
- Announce Doctor saves (off makes a save sound like a quiet night)
- Trial before anyone is voted out (on by default)
- Show who voted for whom after each vote, and who said guilty
- Ghost view: players who are out see every role on their phone
- Discussion timer: off, 2, 3, 5 or 7 minutes
- Move on by itself: the host screen goes to the next step after each reveal
  (on by default; Hold pauses it for one step)

## Host screen controls

| Key     | Does                                   |
|---------|----------------------------------------|
| Space   | The next step (the gold button)        |
| R       | Say the last line again                |
| M       | Narrator on or off                     |
| S       | Sound settings: voice, speed, ambience, effects |
| H       | How to play                            |
| Esc     | Close a dialog                         |

## Names

Names are shown to everyone and read out loud, so the server turns away slurs
and the worst swear words, including spaced-out, stretched and look-alike
spellings ("F u c k", "sh1t"). Names that only contain such letters, like
Kshitij, Hancock or Cassandra, are fine, and names in any script work. Names
that would confuse the narrator, like Doctor or Host, are refused too.

No filter catches everything. On the host screen, **Remove** next to a player
offers **Remove and block the name**, which keeps that name (and look-alike
spellings of it) out of the room for the rest of the night. Blocked names are
listed in the lobby with **Allow again**.

## Good to know

- **New players?** Every phone has a How to play link, and the host screen has
  a How to play button (or press H), listing only the roles in this game.
- **Phone settings.** The home screen's Settings sets the name filled in when
  joining, and turns off the buzz (your night turn, and the vote opening) or
  the keep-awake.
- **A phone locked or dropped out?** Open the page again and it rejoins the same
  seat. On a different phone, tap "Dropped out of a game? Rejoin your seat" and
  enter the room code and seat code, or tap Rejoin next to the player on the host
  screen and scan the QR code it shows.
- **Someone's phone died at night?** After 45 seconds the host screen offers
  "Skip this step", which moves on without that pick.
- **The server restarted?** Rooms and games in progress are saved to
  `.mafia-state.json` and come back when it starts again; phones reconnect on
  their own. Start clean with `npm start -- --fresh`.
- **End game** (top right, during a game) goes back to the lobby after a
  confirmation. Scores for the evening stay.
- Phones keep their screen on during a game when the page comes over HTTPS (the
  hosted version and the apps). Browsers do not allow it on a home-network
  address, so for games at home, set phones to auto-lock after a few minutes.
- Guest Wi-Fi networks often block devices from reaching each other. If phones
  cannot load the join link, use your home network or a phone hotspot that the
  computer also joins.

## Options

```bash
PORT=4000 npm start            # use a different port
MIN_PLAYERS=3 npm start        # try it out with fewer than 6 people
npm start -- --fresh           # ignore saved rooms from last time
STATE_FILE=off npm start       # do not save rooms to disk
PUBLIC_URL=https://play.example.com npm start   # when hosted on the internet
```

## Files

| Path                         | What it is                                                          |
|------------------------------|---------------------------------------------------------------------|
| `server.js`                  | The game: rooms, rules, narration, and the HTTP and event-stream API |
| `public/host.html`           | Host screen: table view, narrator, sound, settings, results         |
| `public/play.html`           | Phone screen: home, join, role card, night turns, hunches, votes    |
| `public/shared.js`           | Code both screens use: roles, rules, avatars, live updates, storage |
| `public/qr.js`               | QR code generator, so no internet is needed for join codes          |
| `public/app.css`             | Shared look, with a night and a day palette                         |
| `public/config.js`           | Server address for the mobile app builds (empty on the web)         |
| `public/fonts/`, `fonts.css` | The three typefaces, bundled (SIL Open Font License)                |
| `public/privacy.html`, `support.html` | Served at `/privacy` and `/support`, with `SUPPORT_EMAIL` filled in |
| `scripts/build-app.js`       | Copies the pages into `www/` and the iOS project (`npm run build:app`) |
| `capacitor.config.json`, `ios/` | The iOS app (Capacitor 8): bundle ID, plugins, Xcode project     |
| `Dockerfile`, `fly.toml`     | Hosting the server online (Fly.io, or any container host)           |
| `scripts/make-icons.js`      | Draws every icon and splash size (`npm run icons`)                  |
| `scripts/screenshots.js`     | Plays a scripted game and captures the store images (`npm run screenshots`) |
| `resources/`                 | Icon and splash sources for the native apps                         |
| `store/`                     | Store screenshots, Play icon and feature graphic                    |
| `test/simulate.js`           | The automated test                                                  |
| `docs/PUBLISHING.md`         | Step by step to the App Store (and notes for Google Play)           |

## Icons and store images

Both scripts use the Google Chrome installed on the computer and need Node 22
or newer. Nothing else is installed.

```bash
npm run icons          # every icon and splash size, from scripts/art.js
npm run screenshots    # plays a scripted game, writes store/ (about a minute)
```

## Test

```bash
npm test
```

Plays 40 complete games with simulated phones (6, 7, 8, 9, 10 and 12 players,
with different settings) against a separate copy of the server. It checks that
every night is called in the order Mafia, Doctor, Detective and that each step
closes before the next one opens; that no phone sees a role, a death, a winner
or a secret ballot before it should; that every win is legitimate; that the
Godfather passes the Detective's check; that skipping a stuck step works; that
a hands-free game runs with the host only pressing Start, opens each vote once
every phone taps Ready to vote, and that Hold stops the countdown; that trials
keep the result secret until it is announced, never let the accused judge
themselves, and send out exactly the players found guilty; and
that games with practice players finish, keep practice players out of the
scores, and let a person take over a practice seat. It also checks the name
filter and name blocking, rejoining by seat code, host keys, the page routes,
and that a room survives a server restart.
