// --- Config ---
const START_ENABLED = false; // bot always starts OFF on page load (set true to auto-start)

const READY_DELAY_MIN = 1500; // ms, random ready-up delay range
const READY_DELAY_MAX = 3000;

const DEFAULTS = {
  autoReady: true,
  delay: 250,
  minimized: false,
  hudLeft: null,
  hudTop: null
};

const BASE_TRANSITION = 'opacity 0.3s ease, border-color 0.3s ease, box-shadow 0.3s ease';

// --- State ---
let settings = { ...DEFAULTS };
let isBotEnabled = START_ENABLED;
let isAutoReadyEnabled = DEFAULTS.autoReady;
let clickIntervalMs = DEFAULTS.delay;
let isMinimized = DEFAULTS.minimized;
let lastClickTime = 0;
let hasClickedReadyUp = false;
let readyClickAt = null; // timestamp when the delayed Ready Up click should fire
let leftQueueSeen = false;
let banCount = 0;

let currentStatus = START_ENABLED
  ? { text: 'STANDBY', color: '#94a3b8' }
  : { text: 'PAUSED', color: '#ef4444' };

let renderToggleState = null;
let hudApi = null;
let hudAbort = null;

const CLICKABLE = 'button, div[role="button"], a';
const BAN_PHRASE = 'banned from playing in queues';

// Dock insets: the right side has site UI (toolbar, + button), so leave extra room
const DOCK_PAD = { left: 24, right: 90, bottom: 24 };

// Short labels so the minimized pill never truncates
const PILL_LABELS = {
  'LEFT QUEUE (PAUSED)': 'LEFT QUEUE',
  'BANNED (PAUSED)': 'BANNED',
  'WAITING ON PLAYERS': 'WAITING',
  'READY UP (MANUAL)': 'READY UP!',
  'READYING UP...': 'READYING...',
  'JOINING QUEUE...': 'JOINING...'
};

const css = (el, styles) => Object.assign(el.style, styles);

// --- Storage (chrome.storage.local) ---
function saveSettings(patch) {
  Object.assign(settings, patch);
  try {
    chrome.storage.local.set(patch);
  } catch (err) {
    console.warn('[AutoQueue] Could not save settings:', err.message);
  }
}

function loadSettings(callback) {
  try {
    chrome.storage.local.get(DEFAULTS, (res) => {
      settings = { ...DEFAULTS, ...res };
      if (![250, 350, 500].includes(settings.delay)) settings.delay = 250;
      isAutoReadyEnabled = settings.autoReady;
      clickIntervalMs = settings.delay;
      isMinimized = settings.minimized;
      callback();
    });
  } catch (err) {
    console.warn('[AutoQueue] Storage unavailable, using defaults:', err.message);
    callback();
  }
}

// --- Helpers ---
function isVisible(el) {
  return el.getClientRects().length > 0;
}
function isUsable(el) {
  return isVisible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
}

function randomBetween(min, max) {
  return Math.round(min + Math.random() * (max - min));
}

function hexToRgba(hex, alpha) {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// One color drives the border, glow, dot and status text
function currentTone() {
  if (!isBotEnabled) return '#ef4444';
  if (currentStatus.text === 'STANDBY') return '#22c55e';
  return currentStatus.color;
}

function toggleBot() {
  isBotEnabled = !isBotEnabled;
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(isBotEnabled ? 'STANDBY' : 'PAUSED', isBotEnabled ? '#94a3b8' : '#ef4444');
}

function pauseBot(reasonText) {
  isBotEnabled = false;
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(reasonText || 'PAUSED', '#ef4444');
  console.log(`[AutoQueue] Auto-paused: ${reasonText}`);
}

function updateHUDStatus(text, color) {
  if (currentStatus.text === text) return;
  currentStatus = { text, color };
  if (hudApi) hudApi.renderStatus(true);
}

// --- Floating HUD UI ---
function createControlPanel() {
  if (!document.body || document.getElementById('aq-hud')) return;

  // Clean up listeners from a previous HUD instance
  if (hudAbort) hudAbort.abort();
  hudAbort = new AbortController();
  const { signal } = hudAbort;

  const hud = document.createElement('div');
  hud.id = 'aq-hud';
  css(hud, {
    position: 'fixed',
    zIndex: '9999999',
    width: '230px',
    backgroundColor: 'rgba(13, 17, 23, 0.95)',
    backdropFilter: 'blur(12px)',
    border: '1px solid transparent',
    borderRadius: '12px',
    fontFamily: 'Inter, -apple-system, system-ui, sans-serif',
    color: '#e2e8f0',
    userSelect: 'none',
    boxSizing: 'border-box',
    transition: BASE_TRANSITION
  });

  // --- Positioning (HUD must be in the DOM for real size) ---
  function clampPosition(left, top) {
    const pad = 12;
    const maxLeft = Math.max(pad, window.innerWidth - hud.offsetWidth - pad);
    const maxTop = Math.max(pad, window.innerHeight - hud.offsetHeight - pad);
    const safeLeft = Math.round(Math.min(Math.max(pad, left), maxLeft));
    const safeTop = Math.round(Math.min(Math.max(pad, top), maxTop));
    css(hud, { left: `${safeLeft}px`, top: `${safeTop}px`, bottom: 'auto', right: 'auto' });
    return { left: safeLeft, top: safeTop };
  }

  function persistPosition() {
    saveSettings({ hudLeft: hud.offsetLeft, hudTop: hud.offsetTop });
  }

  function applyDefaultPosition() {
    css(hud, { left: `${DOCK_PAD.left}px`, top: 'auto', right: 'auto', bottom: `${DOCK_PAD.bottom}px` });
  }

  function resetToDefault() {
    applyDefaultPosition();
    saveSettings({ hudLeft: null, hudTop: null });
  }

  function hasCustomPosition() {
    return settings.hudLeft !== null && settings.hudTop !== null;
  }

  // Snaps to a BOTTOM corner only; right side keeps extra room for the site's UI
  function snapToCorner() {
    const rect = hud.getBoundingClientRect();
    const onLeft = rect.left + rect.width / 2 < window.innerWidth / 2;
    const left = onLeft ? DOCK_PAD.left : window.innerWidth - rect.width - DOCK_PAD.right;
    const top = window.innerHeight - rect.height - DOCK_PAD.bottom;
    hud.style.transition = `${BASE_TRANSITION}, left 0.2s ease, top 0.2s ease`;
    const pos = clampPosition(left, top);
    saveSettings({ hudLeft: pos.left, hudTop: pos.top });
    setTimeout(() => { hud.style.transition = BASE_TRANSITION; }, 250);
  }

  // --- Idle fade ---
  let fadeTimer = null;
  let hovering = false;
  let isDragging = false;

  function wake(ms = 2500) {
    clearTimeout(fadeTimer);
    hud.style.opacity = '1';
    if (hovering || isDragging) return;
    fadeTimer = setTimeout(() => { hud.style.opacity = '0.4'; }, ms);
  }

  hud.addEventListener('mouseenter', () => { hovering = true; wake(); });
  hud.addEventListener('mouseleave', () => { hovering = false; wake(1200); });

  // --- Header Bar ---
  const header = document.createElement('div');
  header.title = 'Drag to move, double-click to reset position';
  css(header, {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
    padding: '8px 12px',
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
    borderRadius: '11px 11px 0 0',
    cursor: 'grab'
  });

  const titleGroup = document.createElement('div');
  css(titleGroup, { display: 'flex', alignItems: 'center', gap: '8px', flex: '1', minWidth: '0' });

  const pulseDot = document.createElement('div');
  pulseDot.id = 'aq-pulse-dot';
  pulseDot.title = 'Bot state';
  css(pulseDot, { width: '9px', height: '9px', borderRadius: '50%', flexShrink: '0' });

  const title = document.createElement('span');
  title.innerText = 'AUTO-QUEUE';
  css(title, { fontSize: '12px', fontWeight: '800', letterSpacing: '1px', color: '#38bdf8' });

  // Status pill (visible only when minimized)
  const pill = document.createElement('div');
  css(pill, { display: 'none', alignItems: 'center', gap: '8px', flex: '1', minWidth: '0' });

  const pillText = document.createElement('span');
  css(pillText, {
    fontSize: '12px',
    fontWeight: '800',
    letterSpacing: '0.3px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    flex: '1',
    minWidth: '0'
  });

  const pillSpeed = document.createElement('span');
  css(pillSpeed, { fontSize: '11px', fontWeight: '800', color: '#38bdf8', fontFamily: 'monospace', flexShrink: '0' });

  pill.appendChild(pillText);
  pill.appendChild(pillSpeed);

  titleGroup.appendChild(pulseDot);
  titleGroup.appendChild(title);
  titleGroup.appendChild(pill);

  const minBtn = document.createElement('button');
  minBtn.id = 'aq-min-btn';
  css(minBtn, {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    height: '24px',
    flexShrink: '0',
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    border: '1px solid rgba(255, 255, 255, 0.18)',
    borderRadius: '6px',
    color: '#f1f5f9',
    cursor: 'pointer',
    fontSize: '14px',
    fontWeight: 'bold',
    padding: '0',
    lineHeight: '1',
    transition: 'all 0.15s ease'
  });

  minBtn.addEventListener('mouseenter', () => {
    css(minBtn, { backgroundColor: 'rgba(56, 189, 248, 0.25)', borderColor: '#38bdf8', color: '#38bdf8' });
  });
  minBtn.addEventListener('mouseleave', () => {
    css(minBtn, { backgroundColor: 'rgba(255, 255, 255, 0.08)', borderColor: 'rgba(255, 255, 255, 0.18)', color: '#f1f5f9' });
  });

  header.appendChild(titleGroup);
  header.appendChild(minBtn);

  // --- Dragging (saved once on release, then snaps to nearest bottom corner) ---
  let moved = false;
  let offsetX = 0, offsetY = 0;

  header.addEventListener('mousedown', (e) => {
    if (e.target === minBtn) return;
    isDragging = true;
    moved = false;
    header.style.cursor = 'grabbing';
    const rect = hud.getBoundingClientRect();
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;
    wake();
  });

  window.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    moved = true;
    clampPosition(e.clientX - offsetX, e.clientY - offsetY);
  }, { signal });

  window.addEventListener('mouseup', () => {
    if (!isDragging) return;
    isDragging = false;
    header.style.cursor = 'grab';
    if (moved) snapToCorner();
    wake(1200);
  }, { signal });

  header.addEventListener('dblclick', resetToDefault);

  window.addEventListener('resize', () => {
    if (hasCustomPosition()) {
      clampPosition(hud.offsetLeft, hud.offsetTop);
      persistPosition();
    }
  }, { signal });

  // --- Hotkey: Alt+Q toggles the bot ---
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyQ') {
      e.preventDefault();
      toggleBot();
    }
  }, { signal });

  // --- Body ---
  const body = document.createElement('div');
  body.id = 'aq-body';
  css(body, {
    padding: '12px 14px',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px'
  });

  function applyMinimized() {
    body.style.display = isMinimized ? 'none' : 'flex';
    minBtn.innerText = isMinimized ? '+' : '−';
    minBtn.title = isMinimized ? 'Expand' : 'Minimize';
    title.style.display = isMinimized ? 'none' : 'inline';
    pill.style.display = isMinimized ? 'flex' : 'none';
    header.style.borderRadius = isMinimized ? '11px' : '11px 11px 0 0';
    header.style.borderBottom = isMinimized ? 'none' : '1px solid rgba(255, 255, 255, 0.08)';
  }

  // Minimize docks to the nearest bottom corner; expand grows away from the nearest screen edge
  minBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const glide = `${BASE_TRANSITION}, left 0.2s ease, top 0.2s ease`;
    const rect = hud.getBoundingClientRect();

    if (!isMinimized) {
      // MINIMIZE: dock to the nearest bottom corner
      const onLeft = rect.left + rect.width / 2 < window.innerWidth / 2;

      isMinimized = true;
      saveSettings({ minimized: true });
      applyMinimized();

      // Pin to the current spot with the new smaller height, then glide down
      hud.style.transition = 'none';
      css(hud, { left: `${rect.left}px`, top: `${rect.top}px`, right: 'auto', bottom: 'auto' });
      void hud.offsetHeight; // force reflow so the glide animates
      hud.style.transition = glide;

      const left = onLeft ? DOCK_PAD.left : window.innerWidth - hud.offsetWidth - DOCK_PAD.right;
      const top = window.innerHeight - hud.offsetHeight - DOCK_PAD.bottom;
      const pos = clampPosition(left, top);
      saveSettings({ hudLeft: pos.left, hudTop: pos.top });
    } else {
      // EXPAND: stay in the same corner and grow away from the nearest screen edge
      const inLowerHalf = rect.top + rect.height / 2 > window.innerHeight / 2;

      isMinimized = false;
      saveSettings({ minimized: false });
      applyMinimized();

      hud.style.transition = 'none';
      css(hud, { left: `${rect.left}px`, top: `${rect.top}px`, right: 'auto', bottom: 'auto' });
      void hud.offsetHeight;
      hud.style.transition = glide;

      // Lower half: keep the bottom edge fixed (grows upward). Upper half: keep the top edge.
      const newTop = inLowerHalf ? rect.bottom - hud.offsetHeight : rect.top;
      const pos = clampPosition(rect.left, newTop);
      saveSettings({ hudLeft: pos.left, hudTop: pos.top });
    }

    setTimeout(() => { hud.style.transition = BASE_TRANSITION; }, 250);
  });

  // --- Status block (largest text in the HUD) ---
  const statusBlock = document.createElement('div');
  statusBlock.title = 'What the bot is doing right now';
  css(statusBlock, {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    paddingBottom: '10px',
    borderBottom: '1px solid rgba(255, 255, 255, 0.08)'
  });

  const statusLabel = document.createElement('span');
  statusLabel.innerText = 'STATUS';
  css(statusLabel, { fontSize: '11px', fontWeight: '700', letterSpacing: '1px', color: '#94a3b8' });

  const statusVal = document.createElement('span');
  statusVal.id = 'aq-status-val';
  css(statusVal, { display: 'block', fontSize: '15px', fontWeight: '800', letterSpacing: '0.4px' });

  statusBlock.appendChild(statusLabel);
  statusBlock.appendChild(statusVal);

  // --- Main Toggle Button ---
  const toggleBtn = document.createElement('button');
  toggleBtn.id = 'aq-toggle-btn';
  toggleBtn.title = 'Start / stop the bot (Alt+Q)';
  css(toggleBtn, {
    width: '100%',
    padding: '10px 0',
    fontSize: '12px',
    fontWeight: '800',
    letterSpacing: '0.5px',
    border: 'none',
    borderRadius: '8px',
    cursor: 'pointer',
    transition: 'all 0.2s ease',
    color: '#ffffff'
  });

  let pulseAnim = null;
  function syncPulse() {
    if (isBotEnabled) {
      if (!pulseAnim) {
        pulseAnim = pulseDot.animate(
          [
            { transform: 'scale(1)', opacity: 1 },
            { transform: 'scale(1.5)', opacity: 0.55 },
            { transform: 'scale(1)', opacity: 1 }
          ],
          { duration: 1600, iterations: Infinity, easing: 'ease-in-out' }
        );
      }
    } else if (pulseAnim) {
      pulseAnim.cancel();
      pulseAnim = null;
    }
  }

  function renderStatus(flash) {
    const tone = currentTone();
    css(hud, {
      borderColor: hexToRgba(tone, 0.6),
      boxShadow: `0 10px 30px rgba(0, 0, 0, 0.8), 0 0 18px ${hexToRgba(tone, 0.35)}`
    });
    css(pulseDot, { backgroundColor: tone, boxShadow: `0 0 10px ${tone}` });
    statusVal.innerText = currentStatus.text;
    statusVal.style.color = tone;
    pillText.innerText = PILL_LABELS[currentStatus.text] || currentStatus.text;
    pillText.title = currentStatus.text; // full text on hover
    pillText.style.color = tone;
    pillSpeed.innerText = `${clickIntervalMs}ms`;

    if (flash) {
      const frames = [{ opacity: 0.25 }, { opacity: 1 }];
      statusVal.animate(frames, { duration: 300, easing: 'ease-out' });
      pillText.animate(frames, { duration: 300, easing: 'ease-out' });
      wake(3000);
    }
  }

  renderToggleState = function () {
    if (isBotEnabled) {
      toggleBtn.innerText = 'ONLINE / READY';
      toggleBtn.style.background = 'linear-gradient(135deg, #15803d, #16a34a)';
      toggleBtn.style.boxShadow = '0 0 12px rgba(34, 197, 94, 0.4)';
    } else {
      toggleBtn.innerText = 'OFFLINE / PAUSED';
      toggleBtn.style.background = 'linear-gradient(135deg, #991b1b, #dc2626)';
      toggleBtn.style.boxShadow = '0 0 12px rgba(220, 38, 38, 0.4)';
    }
    syncPulse();
    renderStatus(false);
  };

  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleBot();
  });

  // --- Option rows (label + badge) ---
  function makeOptionRow(labelText, tip) {
    const row = document.createElement('div');
    row.title = tip;
    css(row, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '7px 10px',
      backgroundColor: 'rgba(255, 255, 255, 0.04)',
      borderRadius: '6px',
      border: '1px solid rgba(255, 255, 255, 0.08)',
      cursor: 'pointer',
      transition: 'opacity 0.2s ease'
    });

    const label = document.createElement('span');
    label.innerText = labelText;
    css(label, { fontSize: '11px', fontWeight: '700', letterSpacing: '0.5px', color: '#e2e8f0' });

    const badge = document.createElement('span');
    css(badge, { fontSize: '11px', fontWeight: '800', padding: '2px 8px', borderRadius: '4px' });

    row.appendChild(label);
    row.appendChild(badge);
    return { row, badge };
  }

  function setBadge(badge, active, activeText, inactiveText) {
    if (active) {
      badge.innerText = activeText;
      css(badge, {
        backgroundColor: 'rgba(34, 197, 94, 0.2)',
        color: '#4ade80',
        border: '1px solid rgba(34, 197, 94, 0.4)'
      });
    } else {
      badge.innerText = inactiveText;
      css(badge, {
        backgroundColor: 'rgba(148, 163, 184, 0.15)',
        color: '#cbd5e1',
        border: '1px solid rgba(148, 163, 184, 0.3)'
      });
    }
  }

  // Auto Ready-Up
  const ready = makeOptionRow(
    'AUTO READY-UP',
    'AUTO: clicks Ready Up for you after a short random delay. MANUAL: you click it yourself.'
  );

  function renderReadyState() {
    setBadge(ready.badge, isAutoReadyEnabled, 'AUTO', 'MANUAL');
  }

  ready.row.addEventListener('click', (e) => {
    e.stopPropagation();
    isAutoReadyEnabled = !isAutoReadyEnabled;
    saveSettings({ autoReady: isAutoReadyEnabled });
    renderReadyState();
  });

  // --- Speed Delay Section ---
  const delaySection = document.createElement('div');
  delaySection.title = 'Minimum delay between Play clicks. Lower = faster.';
  css(delaySection, { display: 'flex', flexDirection: 'column', gap: '6px' });

  const delayHeader = document.createElement('div');
  css(delayHeader, { display: 'flex', justifyContent: 'space-between', alignItems: 'center' });

  const delayTitle = document.createElement('span');
  delayTitle.innerText = 'CLICK SPEED';
  css(delayTitle, { fontSize: '11px', fontWeight: '800', color: '#cbd5e1', letterSpacing: '0.5px' });

  const activeLabel = document.createElement('span');
  activeLabel.id = 'aq-active-speed-text';
  css(activeLabel, { fontSize: '12px', fontWeight: '800', color: '#38bdf8', fontFamily: 'monospace' });

  delayHeader.appendChild(delayTitle);
  delayHeader.appendChild(activeLabel);

  const segmentedBar = document.createElement('div');
  css(segmentedBar, {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, 1fr)',
    padding: '2px',
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
    border: '1px solid rgba(255, 255, 255, 0.08)',
    borderRadius: '8px',
    gap: '2px'
  });

  const speeds = [250, 350, 500];
  const segmentButtons = [];

  function updateActiveSpeed(ms, persist = true) {
    clickIntervalMs = ms;
    if (persist) saveSettings({ delay: ms });
    activeLabel.innerText = `${ms}ms`;
    pillSpeed.innerText = `${ms}ms`;

    segmentButtons.forEach(({ btn, val }) => {
      if (val === ms) {
        css(btn, {
          backgroundColor: 'rgba(56, 189, 248, 0.22)',
          color: '#ffffff',
          fontWeight: '800',
          boxShadow: '0 1px 4px rgba(0, 0, 0, 0.4), inset 0 0 0 1px rgba(56, 189, 248, 0.5)'
        });
      } else {
        css(btn, { backgroundColor: 'transparent', color: '#b6c2d3', fontWeight: '600', boxShadow: 'none' });
      }
    });
  }

  speeds.forEach((ms) => {
    const seg = document.createElement('button');
    seg.innerText = `${ms}ms`;
    seg.title = `Wait ${ms}ms between Play clicks`;
    css(seg, {
      padding: '6px 0',
      fontSize: '12px',
      border: 'none',
      borderRadius: '6px',
      cursor: 'pointer',
      transition: 'all 0.15s ease',
      fontFamily: 'inherit',
      letterSpacing: '0.3px'
    });
    seg.addEventListener('click', () => updateActiveSpeed(ms));
    segmentButtons.push({ btn: seg, val: ms });
    segmentedBar.appendChild(seg);
  });

  delaySection.appendChild(delayHeader);
  delaySection.appendChild(segmentedBar);

  // --- Assemble ---
  body.appendChild(statusBlock);
  body.appendChild(toggleBtn);
  body.appendChild(ready.row);
  body.appendChild(delaySection);

  hud.appendChild(header);
  hud.appendChild(body);

  // Apply saved minimized state BEFORE positioning, so the clamp uses the final size
  applyMinimized();

  // Attach FIRST so offsetWidth/offsetHeight are real, THEN position
  document.body.appendChild(hud);

  if (hasCustomPosition()) {
    clampPosition(settings.hudLeft, settings.hudTop);
  } else {
    applyDefaultPosition(); // bottom-left
  }

  // Remaining initial renders
  renderReadyState();
  updateActiveSpeed(clickIntervalMs, false);
  renderToggleState();
  hudApi = { renderStatus };
  wake(3000);
}

// --- Element Finders ---
function findReadyButton() {
  for (const el of document.querySelectorAll(CLICKABLE)) {
    if (el.closest('#aq-hud')) continue;
    if ((el.textContent || '').toUpperCase().includes('READY UP') && isVisible(el)) return el;
  }
  return null;
}

function findPlayButton() {
  for (const el of document.querySelectorAll(CLICKABLE)) {
    if (el.closest('#aq-hud') || el.closest('header') || el.closest('nav')) continue;
    const txt = (el.textContent || '').trim().toUpperCase();
    if ((txt === '+ PLAY' || txt === 'PLAY') && isUsable(el)) return el;
  }
  return null;
}

// --- Single Main Loop ---
function tick() {
  const onMatch = window.location.pathname.includes('/match/');
  const readyBtn = onMatch ? null : findReadyButton();

  // Reset ready state whenever the modal is gone (runs regardless of bot state)
  if (!readyBtn) {
    hasClickedReadyUp = false;
    readyClickAt = null;
  }

  // Never click anything inside a match
  if (onMatch) {
    if (isBotEnabled) updateHUDStatus('IN MATCH', '#38bdf8');
    return;
  }

  const pageText = document.body ? document.body.innerText : '';

  // Safety: pause when a NEW "banned from playing in queues" message appears.
  // Counting messages means a re-enabled bot pauses again on the next new toast.
  const bans = pageText.toLowerCase().split(BAN_PHRASE).length - 1;
  if (bans > banCount && isBotEnabled) pauseBot('BANNED (PAUSED)');
  banCount = bans;

  // Safety: pause once when the "left queue" message first appears
  const leftQueue = pageText.includes('You have left the queue');
  if (leftQueue && !leftQueueSeen) {
    leftQueueSeen = true;
    if (isBotEnabled) pauseBot('LEFT QUEUE (PAUSED)');
  } else if (!leftQueue) {
    leftQueueSeen = false;
  }

  if (!isBotEnabled) {
    readyClickAt = null; // drop any pending delayed click
    return;
  }

  // Ready-Up modal
  if (readyBtn) {
    if (!isAutoReadyEnabled) {
      updateHUDStatus('READY UP (MANUAL)', '#eab308');
    } else if (!hasClickedReadyUp) {
      if (!isUsable(readyBtn)) return;

      // Always wait a random 1.5-3s before clicking Ready Up
      const now = Date.now();
      if (readyClickAt === null) {
        readyClickAt = now + randomBetween(READY_DELAY_MIN, READY_DELAY_MAX);
        updateHUDStatus('READYING UP...', '#eab308');
        return;
      }
      if (now < readyClickAt) return; // still waiting

      readyBtn.click();
      hasClickedReadyUp = true;
      readyClickAt = null;
      updateHUDStatus('READIED UP', '#22c55e');
      console.log('[AutoQueue] Clicked Ready Up once.');
    } else {
      updateHUDStatus('WAITING ON PLAYERS', '#38bdf8');
    }
    return;
  }

  // Already searching
  const queueArea = document.querySelector('main, .queue-container, #root, #app') || document.body;
  if (queueArea.innerText.includes('Cancel Search')) {
    updateHUDStatus('IN QUEUE', '#38bdf8');
    return;
  }

  // Click Play (rate-limited)
  const now = Date.now();
  if (now - lastClickTime < clickIntervalMs) return;

  const playBtn = findPlayButton();
  if (playBtn) {
    updateHUDStatus('JOINING QUEUE...', '#eab308');
    playBtn.click();
    lastClickTime = now;
  } else {
    updateHUDStatus('STANDBY', '#94a3b8');
  }
}

// --- Lifecycle Mount (starts only after settings are loaded) ---
let tickQueued = false;
function queueTick() {
  if (tickQueued) return;
  tickQueued = true;
  setTimeout(() => {
    tickQueued = false;
    tick();
  }, 50);
}

function start() {
  createControlPanel();

  // Throttled: many DOM mutations collapse into one tick
  new MutationObserver((mutations) => {
    for (const m of mutations) {
      const node = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (node && node.closest && node.closest('#aq-hud')) continue;
      createControlPanel(); // no-op if HUD already exists
      queueTick();
      return;
    }
  }).observe(document.documentElement, { childList: true, subtree: true });

  setInterval(tick, 150);
}

function init() {
  loadSettings(start);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}