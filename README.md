# FPSChallenge Fast Auto-Queue & Ready

A Chrome extension (Manifest V3) that clicks **Play** and **Ready Up** for you on [fpschallenge.eu](https://fpschallenge.eu), with a small floating HUD to control it.

> Not affiliated with FPSChallenge. Automating clicks may be against a site's rules, so check them first and use this at your own risk.

---

## Features

### Bot
- **Auto-queue**: clicks Play on a timer (250 / 350 / 500 ms) until you are in a queue.
- **Auto Ready-Up**: optional, clicks Ready Up the instant it appears, once per match, on any page of the site.
- **Auto-pause** with a reason banner and a **Resume** button when:
  - the site says you are banned from queues
  - you left the queue
  - the join timeout (1m / 2m / 5m / Off) runs out
- **State survives refresh**: on stays on, paused stays paused.
- **Live sync**: bot state and all settings sync across open tabs.
- **One clicker at a time**: with several tabs open, only the last-focused tab with a Play button clicks. The others show `ELSEWHERE`.

### HUD
- **Island mode**: idle = small pill, opens on hover (or when your cursor gets close) and when it needs you. After an auto-pause it opens for 5 seconds, then folds back down.
- **Orb**: while paused and collapsed, the pill shrinks to just the ring.
- **Reactor ring**: 12 ticks count down the join timeout (sky → amber → red).
- **Skins**: Glass, Carbon, Neon (hover to preview).
- **Sizes**: S / M / L. Drag to move, flick to dock to a bottom corner.
- **Settings**: size, speed, timeout, fade, island, skin, reset.
- **Status colors**:

| State | Color |
|---|---|
| Joining / Ready Up (manual) | Amber |
| In queue | Sky blue |
| Waiting on players | Teal |
| Match phases | Violet |
| Readied up / Finished | Green |
| Paused / Banned | Red |

### Shortcuts
| Action | How |
|---|---|
| Start / stop | `Alt + Q`, or the START / STOP button |
| Start / stop (collapsed) | Right-click the pill or orb, or double-click the ring |
| Move HUD | Drag the header |
| Reset HUD position | Double-click the header |
| Reset one setting | Double-click its row |

---

## Install (developer mode)

1. Download or clone this repo:
   ```bash
   git clone https://github.com/AbdulM0iZ-2004/fps_Auto_Queue.git
   ```
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the project folder.
4. Open [fpschallenge.eu](https://fpschallenge.eu), go to a queue page, and press **START** on the HUD (or `Alt + Q`).

After editing `content.js`, click the reload icon on the extension card and refresh the site tab.

---

## Project structure

```
fps_Auto_Queue/
├── manifest.json   # MV3 manifest, runs content.js on fpschallenge.eu
└── content.js      # bot loop + HUD (Shadow DOM, no dependencies)
```

## Permissions & privacy

- `storage`: saves your settings in `chrome.storage.local`.
- Runs only on `fpschallenge.eu` and its subdomains.
- No network requests, no analytics, no data leaves your browser.

## How it works

A single loop (every 150 ms, plus a DOM observer) reads the page text and buttons, then decides what to do: click Play, click Ready Up, show a match phase, or auto-pause. The HUD lives inside a Shadow DOM, so the site's CSS can't break it.

## Known limits

- The bot finds buttons by their text (`PLAY`, `READY UP`), so a site redesign can break it.
- Tabs on different subdomains don't see each other, so the one-clicker rule won't apply across them.
- Two tabs that were never focused can both click until you focus one.

## License

Personal project. Add a license (e.g. MIT) before accepting contributions.
