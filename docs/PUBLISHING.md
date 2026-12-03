# Putting Quiet Town on the App Store

Store name: **Quiet Town: Mafia Party Game**. Name under the icon: **Quiet
Town**. Bundle ID: **com.quiettown.party**.

The iOS app is built: an Xcode project in `ios/` that wraps the same pages as
the web version, with native haptics, keep-awake and status bar. What is left
needs your accounts, your money or this Mac's disk, so it is written here as
steps for you to follow.

## How the app works

- The pages are bundled inside the app. The phone screen is its home screen;
  Host a game opens the host screen from inside the app.
- Every copy of the app, and every browser, talks to **one game server on the
  internet**. That is what lets a group play without being on the same Wi-Fi as
  a laptop, and lets friends without the app join from the QR code in a
  browser.
- So the server has to be online, on an `https` address, before the app can be
  submitted. iOS refuses plain `http` from apps.

## What is done

| Piece | Where |
|---|---|
| iOS project (Capacitor 8, Swift Package Manager, no CocoaPods needed) | `ios/`, `capacitor.config.json` |
| Bundle ID `com.quiettown.party`, version 1.0, iPhone and iPad, iOS 15 and up | Xcode project |
| App icon (1024, no alpha) and splash screen | `ios/App/App/Assets.xcassets` |
| iPhone held upright; iPad any way round | `ios/App/App/Info.plist` |
| Encryption question answered ("No": only standard HTTPS) | `Info.plist`, `ITSAppUsesNonExemptEncryption` |
| Haptic buzz on your turn and when the vote opens | `@capacitor/haptics` |
| Screen kept on during a game | `@capacitor-community/keep-awake` |
| Status bar follows the night and day palettes | `@capacitor/status-bar` |
| Narrator asks iOS to play like a media app, so the silent switch should not mute it (confirm on a real iPhone) | `navigator.audioSession` in `host.html` |
| Fonts bundled, nothing loaded from Google or any other company | `public/fonts/` |
| Privacy policy and support pages, with your contact address | `/privacy`, `/support` |
| Links to both from the home screen and Settings | `play.html` |
| Name filter, and Remove and block on the host (guideline 1.2) | `server.js`, `host.html` |
| Practice players, so a reviewer can play alone | `server.js` |
| Server ready for hosting: Dockerfile, Fly.io settings, rooms saved on shutdown | `Dockerfile`, `fly.toml` |
| Store screenshots for iPhone 6.9" and iPad 13" | `store/app-store/` |

## Step 1: make room on this Mac and install Xcode

Xcode is not installed yet (only the command line tools are), and the disk
had about 4.5 GB free. Xcode with the iOS platform needs roughly 35 GB free
while it installs.

1. Free up space: System Settings > General > Storage shows what is large.
2. Install **Xcode** from the Mac App Store. Open it once and let it install
   the iOS platform when it asks.
3. Point the command line at it (asks for your password):

   ```bash
   sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
   ```

## Step 2: try the app in the iPhone Simulator (free, no accounts)

The `--dev` build points the app at the game server on this Mac, which the
Simulator can reach.

```bash
npm start
```

In a second terminal:

```bash
npm run build:app -- --dev
```

```bash
npx cap open ios
```

In Xcode, pick an iPhone simulator at the top and press Run. Host a game in
a browser at `http://localhost:3000/host`, fill the table with practice
players, and join from the Simulator.

Never upload a `--dev` build: it only works on this Mac.

## Step 3: put the game server online

Recommended: **Fly.io**. It deploys straight from this folder (no GitHub
needed), gives a free `https://<name>.fly.dev` address (no domain needed), and
keeps a small disk for saved rooms. It needs a payment card; with the settings
in `fly.toml` (one small machine that sleeps when nobody is playing, and a 1 GB
disk) expect about $1 to $3 a month.

1. Install the Fly command line and sign up (or log in):

   ```bash
   brew install flyctl
   ```

   ```bash
   fly auth signup
   ```

2. Create the app from the settings in `fly.toml`. When it asks, keep the
   existing configuration, pick a free name such as `quiet-town` (it becomes `<name>.fly.dev`), and
   pick the region nearest to where you play:

   ```bash
   fly launch --no-deploy
   ```

3. Make the disk for saved rooms, in the same region (skip this if
   `fly volumes list` already shows `mafia_data`):

   ```bash
   fly volumes create mafia_data --size 1
   ```

4. Tell the server its address and the contact for the privacy and support
   pages (an address you are happy to publish; Apple shows it to users):

   ```bash
   fly secrets set PUBLIC_URL=https://<name>.fly.dev SUPPORT_EMAIL=<your support address>
   ```

5. Deploy, and keep it to one machine (rooms live in that machine's memory):

   ```bash
   fly deploy
   ```

   ```bash
   fly scale count 1
   ```

6. Check `https://<name>.fly.dev`, `/privacy` and `/support` in a browser, and
   play a round with friends through the web version.

**Free instead: Render (live now).** The game runs at
`https://quiet-town.onrender.com`, and the iOS project is built against it
(`MAFIA_SERVER=https://quiet-town.onrender.com npm run build:app`).
`render.yaml` runs the server on Render's free plan
(see "Play anywhere, free" in the README). It works for the web version and
the app alike, with two catches: the server takes about a minute to wake after
15 quiet minutes, and rooms are forgotten when it sleeps or redeploys. Fine for
playing with friends; for a public App Store release, a paid plan that never
sleeps is kinder to strangers.

Any other host that runs a container works too (Railway, for example): use the
`Dockerfile`, a persistent disk at `/data`, one instance, and the same
`PUBLIC_URL` and `SUPPORT_EMAIL` settings.

## Step 4: join the Apple Developer Program

$99 a year, at developer.apple.com/programs. Enrolling as an individual is
quickest; approval can take a day or two. You need it for TestFlight and the
App Store.

## Step 5: build for the App Store

1. Build the app's pages against the hosted server:

   ```bash
   MAFIA_SERVER=https://<name>.fly.dev npm run build:app
   ```

2. `npx cap open ios`. In Xcode, select the App target > Signing &
   Capabilities, tick "Automatically manage signing" and pick your team.
3. Try it on your own iPhone: plug it in, select it at the top, press Run.
   Check the narrator (also with the silent switch on), the buzz, and what
   happens when the phone locks mid-night.
4. Product > Archive, then Distribute App > App Store Connect. The build
   appears in App Store Connect after a few minutes.

For each later release, raise the version (App target > General > Version and
Build) before archiving.

## Step 6: the App Store Connect listing

1. **Reserve the name early.** App Store names are unique, and creating the
   app record is what reserves "Quiet Town: Mafia Party Game" for you. On 3
   December 2026 no live app used "Quiet Town" (checked in the US, UK and India
   stores); an unreleased app could still hold it, which you only find out
   here. Do a quick trademark search before you commit.
2. **New app**: platform iOS, name "Quiet Town: Mafia Party Game", the bundle
   ID `com.quiettown.party`, any SKU. (To use a different bundle ID, change it in
   `capacitor.config.json` and in Xcode before the first upload; it cannot
   change afterwards.)
3. **Category**: Games, with Board or Family as the subcategory.
4. **URLs**: Support `https://<name>.fly.dev/support`, Privacy Policy
   `https://<name>.fly.dev/privacy`.
5. **Screenshots** from `store/app-store/iphone-6.9/` and
   `store/app-store/ipad-13/`. They show `play.example.com` on the host screen;
   to show the real address, run
   `MAFIA_SERVER=https://<name>.fly.dev npm run screenshots` first.
6. **App Privacy**: Data Not Linked to You > User Content > Other User Content
   (the player name), for App Functionality. No tracking.
7. **Age rating**: answer the questionnaire honestly (make-believe killing,
   no images of violence). Expect 9+ or 12+.
8. **Price**: free, or a price tier. Any later paid unlock has to use Apple's
   in-app purchase.
9. **Review notes.** Guideline 4.2 ("minimum functionality") is the main
   rejection risk for apps built on web pages, so say what is native and how to
   test alone. A starting point:

   > Quiet Town is a Mafia party game for 6 to 12 people in one room. One device
   > hosts and narrates aloud; each player plays on their own phone. To test
   > with one device: tap Host a game, then "Fill to 6 with practice players",
   > then Deal roles. Practice players play every turn, and the host screen narrates
   > the whole game. To play a seat yourself, open the app on a second device
   > (or a browser at https://<name>.fly.dev), tap Join a game, and enter the
   > room code. Native features: haptic alerts on your turn and when the vote
   > opens, the screen kept on during a game, and a status bar that follows the
   > game's night and day.

10. Send the build to **TestFlight** first and play a real game with friends.
    Then Submit for Review.

## Google Play, later

The same pages work for Android: `npm install -D @capacitor/android@^8`, then
`npx cap add android`, and build in Android Studio. A Google Play developer
account is $25 once. New personal accounts must run a closed test with a group
of testers for some days before going public; check the current numbers in
Play Console. The Play icon, feature graphic and phone screenshots are in
`store/play/`.

## Costs at a glance

| Item | Cost |
|---|---|
| Apple Developer Program | $99 a year |
| Hosting on Fly.io (small machine that sleeps when idle, 1 GB disk) | about $1 to $3 a month |
| A domain of your own (optional; `<name>.fly.dev` works) | about $10 to $20 a year |
| Google Play, if you add Android | $25 once |
