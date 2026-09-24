# FPSChallenge Auto-Queue & Match Assistant

A lightweight, high-performance Google Chrome extension (Manifest V3) designed to streamline matchmaking, queue monitoring, and pre-match voting on [fpschallenge.eu](https://fpschallenge.eu).

---

## ⚡ Key Features

* **Smart Auto-Queue:** Continuously monitors the matchmaking page and clicks `+ PLAY` as soon as a slot opens up.

* **Single-Click Auto Ready-Up:** Accepts `READY UP` modals instantly with a single-click lock to prevent spamming the server during the 30-second window.

* **Independent Ready-Up Toggle:** Control auto-accept behavior independently (**ON** vs **MANUAL**) to prevent accidental AFK match penalties when stepping away.

* **Live Tab Title Counter (`[X/10]`):** Updates the browser tab title in real-time (`[X/10] FPSChallenge`), allowing you to monitor queue progress while alt-tabbed.

* **Auto Server Location Voter:** Automatically votes for the **Dubai, United Arab Emirates** server region the moment the pre-match location draft appears.

* **Safety Auto-Pauses:**
  * Pauses immediately when an active match warning appears (`"You have a game in progress"`).
  * Pauses automatically whenever you leave or cancel a search (`"You have left the queue"`).

* **Custom Floating HUD:**
  * **Draggable & Clamped:** Drag anywhere on the screen without the window sliding out of bounds.
  * **Position Persistence:** Remembers your preferred coordinates via `localStorage`.
  * **Quick Reset:** Double-click the header bar to reset the HUD to the bottom-right corner.
  * **Collapsible:** Minimize button (`−` / `+`) collapses the panel into a compact badge.
  * **Segmented Speed Switch:** Clean, crisp toggle between **250ms**, **350ms**, and **500ms** polling rates.

---

## 📁 Repository Structure

```text
├── manifest.json       # Manifest V3 extension configuration
├── content.js          # Core automation logic, observers, and floating HUD UI
└── README.md           # Documentation
