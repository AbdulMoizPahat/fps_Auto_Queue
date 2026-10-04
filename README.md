# FPSChallenge Fast Auto-Queue & Ready

A Chrome extension (Manifest V3) that automates the repetitive parts of queuing on [FPSChallenge](https://fpschallenge.eu): it joins the queue, readies up, and votes for your server, while a small on-page HUD shows what it is doing.

> ⚠️ **Disclaimer:** This is an unofficial, personal project. It is not affiliated with FPSChallenge. Automating clicks may go against the site's rules, so check their Terms of Service and use it at your own risk.

---

## ✨ Features

| Feature | What it does |
|---|---|
| **Auto Play** | Clicks **Play** on the queue page at a configurable speed (250 / 350 / 500 ms). |
| **Auto Ready-Up** | Clicks **Ready Up** once per match found, after a random 1.5-3 s delay. Can be switched to MANUAL. |
| **Auto server vote** | Votes for a fixed server (default: Dubai) once per match, only in the match you were readied into. |
| **Ban auto-pause** | Pauses the bot when the "banned from playing in queues" message appears, so it never spams the site. |
| **Left-queue auto-pause** | Pauses when you cancel the queue manually, so it doesn't instantly rejoin. |
| **Join timeout** | If the bot keeps pressing Play and you are still not in a queue after 2 minutes, it stops itself. A countdown is shown in the HUD. |
| **Match phase status** | Shows `SERVER VOTE`, `PICKING PLAYERS`, `MAP VETO` or `MATCH FINISHED` while you are on a match page. |

---

## 🎛️ The HUD

A floating panel that stays out of the way:

- **Status** shows what the bot is doing right now, with a colour-coded border and glow
- **ON / OFF button** with a pulsing dot while the bot is active
- **Auto Ready-Up toggle** (`AUTO` / `MANUAL`)
- **⚙ Settings** panel with **Size** (S / M / L) and **Click speed**
- **Minimize** collapses it to a one-line status pill. The pill shows the join-timeout countdown while it is running.
- **Drag** it anywhere and it snaps to the nearest bottom corner. It is anchored to the bottom edge, so zooming the page won't push it up the screen.
- **Double-click** the header to reset it to the bottom-left
- **Idle fade** drops it to 40% opacity until you hover over it or the status changes
- **Hotkey:** `Alt + Q` toggles the bot

Settings are saved with `chrome.storage.local`.

---

## 📦 Installation

The extension is not on the Chrome Web Store, so load it manually:

1. Download or clone this repository:
```bash
   git clone https://github.com/AbdulM0iZ-2004/fps_Auto_Queue.git
```
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the project folder.
5. Open FPSChallenge. The HUD appears in the bottom-left corner.

To update, pull the latest files and press **Reload** on the extension card, then refresh the site.

---

## 🚀 Usage

1. Go to the matchmaking page on FPSChallenge.
2. Click **ONLINE / READY** on the HUD (or press `Alt + Q`).
3. The bot joins the queue, readies up when a match is found, and votes for the server.
4. Press `Alt + Q` again at any time to stop it.

The bot **always starts OFF** after a page load, on purpose. You turn it on when you want it.

### Status reference

| Status | Meaning |
|---|---|
| `PAUSED` | The bot is off. |
| `STANDBY` | The bot is on and waiting for something to do. |
| `JOINING QUEUE...` | Pressing Play. |
| `IN QUEUE` | You are searching for a match. |
| `READYING UP...` | Match found, waiting out the random delay. |
| `READIED UP` / `WAITING ON PLAYERS` | Ready Up clicked, waiting for the others. |
| `READY UP (MANUAL)` | Auto Ready-Up is off, so click it yourself. |
| `VOTING SERVER...` / `VOTED DUBAI` | Server vote in progress or done. |
| `BANNED (PAUSED)` | A ban message appeared and the bot stopped itself. |
| `LEFT QUEUE (PAUSED)` | You left the queue and the bot stopped itself. |
| `JOIN TIMEOUT (PAUSED)` | It could not get into a queue within 2 minutes. |

---

## 🛡️ Safety behaviour

- **Never presses Play or Ready on match pages.** The only click made there is the one-time server vote.
- **The vote only happens in your own match.** The first match page opened within 5 minutes of a Ready Up is treated as yours, so browsing other players' matches never triggers anything.
- **One vote per match,** and nothing happens if the chosen server isn't listed.
- **Random delays** before Ready Up (1.5-3 s) and voting (0.7-1.5 s).
- **Auto-pauses** on a ban message, on leaving the queue, and on the join timeout.

---

## ⚙️ Configuration

Edit the constants at the top of `content.js`:

| Constant | Default | Purpose |
|---|---|---|
| `START_ENABLED` | `false` | Start the bot ON after a page load. |
| `AUTO_VOTE_SERVER` | `true` | Turn the automatic server vote on or off. |
| `VOTE_SERVER` | `'DUBAI'` | Server to vote for. It must match the name on the vote card. |
| `READY_DELAY_MIN` / `READY_DELAY_MAX` | `1500` / `3000` | Random Ready Up delay, in ms. |
| `VOTE_DELAY_MIN` / `VOTE_DELAY_MAX` | `700` / `1500` | Random vote delay, in ms. |
| `JOIN_TIMEOUT_MS` | `120000` | Stop the bot if it can't join a queue in this time. |
| `MY_MATCH_WINDOW` | `300000` | How long after a Ready Up a match page counts as yours. |

---

## 🗂️ Project structure

```
fps_Auto_Queue/
├── manifest.json   # Manifest V3, "storage" permission, runs on fpschallenge.eu
└── content.js      # Everything: HUD, automation loop, settings
```

The extension is a single content script. No background worker and no network requests.

---

## 🧰 Troubleshooting

| Problem | Fix |
|---|---|
| HUD isn't showing | Reload the extension at `chrome://extensions`, then refresh the site. |
| HUD is in a weird spot | Double-click its header to reset it to the bottom-left. |
| Bot does nothing | Make sure it is ONLINE (green) and you are on the queue page. |
| Status says `VOTED DUBAI` but no vote counted | The vote card's markup may have changed. Open an issue with the element's HTML (right-click the card, then **Inspect**). |
| A phase label looks wrong | The match-phase labels rely on text on the page. Update `MATCH_PHASES` in `content.js`. |
| Stopped working after a site update | The bot finds buttons by their text (`PLAY`, `READY UP`, `Cancel Search`). If the site changes them, update the finders in `content.js`. |

---

## ⚠️ Known limitations

- It depends on FPSChallenge's page text and markup, so a site redesign can break it.
- It identifies "your match" by timing, so declining a Ready Up and then opening another match within 5 minutes could be mistaken for yours.
- Auto-requeue after a match is deliberately **not** included, because the Rejoin Queue button appears on every finished match, including ones you did not play.

---

## 🤝 Contributing

Issues and pull requests are welcome. If something breaks after a site update, a screenshot plus the console output (`F12`, filter for `[AutoQueue]`) helps a lot.
