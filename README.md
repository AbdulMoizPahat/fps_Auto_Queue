# FPSChallenge Fast Auto-Queue & Ready

A small Chrome extension for [fpschallenge.eu](https://fpschallenge.eu) that clicks **Play** and **Ready Up** for you. Its whole interface is the **Edge Line**: a thin status strip across the top of the page.

## Features

- **Auto-queue:** clicks Play until you're in the queue.
- **Auto-ready:** Instant, at 10s left, or Manual.
- **Join timeout:** stops after 1, 2 or 5 minutes without getting into the queue (or never).
- **Safety pauses:** stops if you're banned or you leave the queue.
- **Requeue wait:** holds off for 30s when someone else fails to ready up.
- **One tab clicks:** with several tabs open, only one clicks Play.
- **Live score:** updates the score on match pages and shows the round split on the line.
- **No dependencies:** plain JavaScript, no build step.

## Install

1. Download or clone this repository.
2. Open `chrome://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the folder containing `manifest.json`.
5. Open or refresh fpschallenge.eu.

## Controls

| Action | Result |
|---|---|
| Click the label | Start / stop or resume. When it shows **READY UP!**, readies you up |
| `Alt+Q` | Start / stop |
| Right-click the label, or hover and click ⚙ | Ready mode and join timeout |
| `Esc` or click outside | Close the menu |

## Line colors

| Color | Meaning |
|---|---|
| Grey | Off, standby or another tab is in charge |
| Amber | Joining, or waiting to ready at 10s |
| Blue | In queue or requeueing |
| Red | Ready up yourself, or paused for a problem |
| Green | Readied, waiting or finished |
| Purple | Match setup or in match |
| Blue / orange split | Round score of the first and second team |

## Privacy

The only permission is `storage`, used to save your settings. The extension requests match scores from fpschallenge.eu using your signed-in session and sends nothing to other servers.

## Disclaimer

This is an unofficial project, not affiliated with FPSChallenge. Check the site's rules before using automation; you use it at your own risk.

## Author

[AbdulM0iZ-2004](https://github.com/AbdulM0iZ-2004)
