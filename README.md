# FPSChallenge Auto-Queue & Ready

A small Chrome extension for [FPSChallenge](https://fpschallenge.eu) that readies you up and puts you back in the queue when your match ends.

## Features

- **Auto Ready Up:** instantly, at 10 seconds, or manually.
- **Auto Rejoin Queue:** clicks **Rejoin Queue** once when *your* match ends. Other players' matches and old results are ignored.
- **Live match score:** keeps the score on the match page up to date, checking every second once a team reaches 12.
- **One-button control:** a button beside the chat and bell icons, styled like the site.
- **Safety stop:** turns itself off if the site says you are banned from queues.

It does **not** click **Find a match**. You join the first queue yourself.

## Install

1. Download or clone this repository:
   ```bash
   git clone https://github.com/AbdulM0iZ-2004/fps_Auto_Queue.git
   ```
2. Open `chrome://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the project folder.
5. Refresh FPSChallenge.

## Usage

| Action | Result |
|---|---|
| Click the button, or press `Alt+Q` | Turn the bot on or off |
| Right-click the button | Choose **Instant**, **At 10s** or **Manual** ready |
| Click the red **READY UP!** button (Manual mode) | Ready up |

| Button | Meaning |
|---|---|
| Teal, **Auto** | On, readies instantly |
| Teal, **At 10s** | On, readies at 10 seconds |
| Small teal square | On, manual ready |
| Small dark square | Off |
| Red | Ready up now, or banned |

## How it knows it's your match

It reads your profile link from the sidebar avatar and looks for the same link in the players of a live match. Keep that match tab open until the match ends. If you first open a match after it has finished, click **Rejoin Queue** yourself.

## Good to know

- Chrome slows down hidden tabs, so actions can be delayed while you are in game.
- The extension depends on the site's layout and text. A site update can break it.
- Check the site's rules on automation before using it. Use it at your own risk.

## Privacy

Settings are saved in Chrome's storage. Your profile link and the current match number are saved in the site's browser storage. The extension only requests data from FPSChallenge.

## Files

| File | Purpose |
|---|---|
| `manifest.json` | Extension setup (Manifest V3) |
| `content.js` | All the logic and the button |

## Author

[AbdulM0iZ-2004](https://github.com/AbdulM0iZ-2004)
