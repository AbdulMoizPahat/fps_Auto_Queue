FPSChallenge Auto-Queue & Match Assistant
Documentation & Project Overview

1. Overview
A lightweight, high-performance Google Chrome extension (Manifest V3) designed to streamline matchmaking, queue monitoring, and pre-match voting on fpschallenge.eu.

2. Key Features
- Smart Auto-Queue: Continuously monitors the matchmaking page and clicks + PLAY as soon as a slot opens up.
- Single-Click Auto Ready-Up: Accepts READY UP modals instantly with a single-click lock to prevent spamming the server during the 30-second window.
- Independent Ready-Up Toggle: Control auto-accept behavior independently (ON vs MANUAL) to prevent accidental AFK match penalties when stepping away.
- Live Tab Title Counter ([X/10]): Updates the browser tab title in real-time ([X/10] FPSChallenge), allowing you to monitor queue progress while alt-tabbed.
- Auto Server Location Voter: Automatically votes for the Dubai, United Arab Emirates server region the moment the pre-match location draft appears.
- Safety Auto-Pauses:
  * Pauses immediately when an active match warning appears ("You have a game in progress").
  * Pauses automatically whenever you leave or cancel a search ("You have left the queue").
- Custom Floating HUD:
  * Draggable & Clamped: Drag anywhere on the screen without the window sliding out of bounds.
  * Position Persistence: Remembers your preferred coordinates via localStorage.
  * Quick Reset: Double-click the header bar to reset the HUD to the bottom-right corner.
  * Collapsible: Minimize button (− / +) collapses the panel into a compact badge.
  * Segmented Speed Switch: Clean, crisp toggle between 250ms, 350ms, and 500ms polling rates.

3. Repository Structure
- manifest.json: Manifest V3 extension configuration
- content.js: Core automation logic, observers, and floating HUD UI
- README.md: Documentation

4. Installation & Setup
Step 1: Download the Files
Clone this repository or download the ZIP and extract it to a folder on your computer:
git clone https://github.com/AbdulM0iZ-2004/cod4-auto-join-extension.git

Step 2: Open Chrome Extensions
Open Google Chrome and enter the following into your address bar:
chrome://extensions/
Enable Developer mode using the toggle switch in the top-right corner.

Step 3: Load the Extension
Click the Load unpacked button in the top-left corner.
Select the project folder containing manifest.json and content.js.

Step 4: Launch
Navigate to fpschallenge.eu.
The floating Auto-Queue control panel will appear in the bottom-right corner.

5. HUD Controls & Usage
- ONLINE / OFFLINE: Main toggle switch to engage or pause queue-sniping.
- AUTO READY-UP: Flip between ON (auto-accepts popups) and MANUAL (manual clicks only).
- CLICK SPEED: Choose polling interval: 250ms, 350ms, or 500ms (recommended: 250ms or 350ms).
- Header Drag: Click and hold anywhere on the title bar to reposition the HUD.
- Header Double-Click: Resets the HUD to default coordinates (bottom: 24px, right: 24px).
- Minimize (− / +): Collapses the settings panel into a mini badge to keep your viewport clear.

6. Security & Performance
- Zero Layout Thrashing: Tab title updates modify the document <head> directly without triggering DOM reflows or GPU repaints.
- 100% Client-Side: No external network requests, third-party analytics, or data collection. All settings are stored locally in your browser's localStorage.
- Rate-Limit Friendly: Preset with safe delays (250ms+) to ensure consistent interaction without triggering server rate limits.
