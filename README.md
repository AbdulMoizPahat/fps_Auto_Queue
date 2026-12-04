# 🎯 FPS-JOIN-Queue Bot

A Chrome extension that adds a small, clean HUD to **fpschallenge.eu** and keeps you moving through the queue: it presses **Play**, clicks **Ready Up** for you, and pauses itself when something goes wrong.

> ⚠️ **Unofficial project.** This is a personal automation tool, not made by or affiliated with FPSChallenge. Use it at your own risk and make sure it fits the site's rules.

<!-- TODO: add a screenshot or GIF of the HUD here -->
<!-- ![HUD preview](docs/hud.png) -->

---

## ✨ Features

### 🤖 Automation
- **Auto-Play:** presses Play for you (only in the focused tab, and never on the Play hub page)
- **Auto-Ready:** clicks **Ready Up** the moment it appears, or waits until about **10 seconds** are left (your choice)
- **Works on match pages and the profile page** too
- **Re-queue cooldown:** holds off for 30 seconds after someone fails to ready up, so it doesn't spam Play
- **Resumes after a PC restart** if it was running last time

### 🛡️ Safety stops
The bot pauses itself automatically when:
- you get the **"banned from queues"** error
- you **leave the queue**
- **Play keeps being pressed** but you never enter a queue within your **join timeout** (1m / 2m / 5m / Off)

Auto-pauses are never saved as "off", so your real on/off choice is kept.

### 🧭 The HUD
- A crosshair ring with a **tick ring** that drains with the join timeout / Ready Up window
- An **outer arc** and a big countdown digit for the last 10 seconds
- A small **label** under the ring showing the current status (`IN QUEUE`, `READY UP!`, `STANDBY`, ...)
- **Tap the ring** to start or stop the bot
- **Live score** on match pages (can be switched off)
- Stays clear of the site's right-side toolbar so its tooltips remain visible

### ⚙️ Settings wheel
Hold (or right-click) the ring to open the quick settings:

| Setting | Options |
|---|---|
| **Ready** | Instant · At 10s · Manual |
| **Timeout** | 1m · 2m · 5m · Off |
| **Skin** | Carbon · Liquid · Minimal Flat |
| **Size** | S · M · L (+ Reset) |
| **Layout** | Arc wheel · Text row |

All settings **persist across refreshes**, sync live between tabs, and (except on/off) **sync across your Chrome profiles**.

---

## 🚀 Installation

This extension is loaded in **developer mode**:

1. Download or clone this repo:
   ```bash
   git clone https://github.com/AbdulM0iZ-2004/fps_Auto_Queue.git
   cd fps_Auto_Queue
   ```
2. Open Chrome and go to `chrome://extensions`
3. Turn on **Developer mode** (top right)
4. Click **Load unpacked** and select the project folder (the one containing `manifest.json`)
5. Open **fpschallenge.eu**. The HUD appears on the page.

To update later, pull the latest changes and press the **reload** icon on the extension card.

---

## 🕹️ Usage

| Action | What to do |
|---|---|
| Start / stop the bot | Tap the ring (or press **Alt + Q**) |
| Open quick settings | Hold the ring or right-click it |
| Change a setting | Tap its icon to cycle, or hold the icon to see all choices |
| Undo a Reset | Use the **Undo** button that appears for a few seconds |

---

## 🗂️ Project structure

```
├── manifest.json   # extension manifest
└── content.js      # the bot logic and the whole HUD (runs on the site)
```

---

## 🛠️ Tech

- Plain **JavaScript** (no frameworks, no build step)
- Chrome Extension **Manifest V3** content script
- `chrome.storage` for settings (local for on/off, sync for the rest)
- HUD drawn with SVG, CSS and the Web Animations API

---

## ⚠️ Disclaimer

This project is for learning and personal convenience. The author is not responsible for bans, penalties or any other consequences of using it. Respect the site's terms and other players.

---

## 📜 License

<!-- TODO: choose a license, e.g. MIT -->
MIT © <your name>
