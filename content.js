// --- Config ---
const READY_DELAY_MIN = 1500;     // ms, random ready-up delay range
const READY_DELAY_MAX = 3000;

const SIZE_SCALE = { S: 0.85, M: 1, L: 1.2 };
const FADE_OPACITY = { off: 1, dim: 0.4, faint: 0.15 };

const DEFAULTS = {
  enabled: false,     // bot on/off, persisted across refreshes
  joinTimeoutMin: 5,  // stop the bot if it can't get into the queue in this many minutes (0 = off)
  fadeLevel: 'dim',   // HUD opacity when idle: 'off' | 'dim' | 'faint'
  autoReady: false,
  delay: 350,
  size: 'S',
  minimized: false,
  hudSide: 'left',    // which bottom corner the HUD is docked to: 'left' | 'right'
};

const BASE_TRANSITION = 'opacity 0.3s ease, border-color 0.3s ease, box-shadow 0.3s ease';

// --- State ---
let settings = { ...DEFAULTS };
let isBotEnabled = DEFAULTS.enabled;
let isAutoReadyEnabled = DEFAULTS.autoReady;
let clickIntervalMs = DEFAULTS.delay;
let isMinimized = DEFAULTS.minimized;
let lastClickTime = 0;
let hasClickedReadyUp = false;
let readyClickAt = null;  // timestamp when the delayed Ready Up click should fire
let readyDelayMs = 0;     // length of the current Ready Up delay
let joinDeadline = null;  // timestamp when the join timeout stops the bot
let leftQueueSeen = false;
let banCount = 0;
let pauseReason = null;   // why the bot auto-paused (shown in the banner)

let currentStatus = { text: 'PAUSED', color: '#ef4444' };

let renderToggleState = null;
let hudApi = null;
let hudAbort = null;

const CLICKABLE = 'button, div[role="button"], a';
const BAN_PHRASE = 'banned from playing in queues';

// Dock insets: the right side has site UI (toolbar, + button), so leave extra room
const DOCK_PAD = { left: 24, right: 90, bottom: 24 };

// Banner text for each auto-pause
const PAUSE_REASONS = {
  'BANNED (PAUSED)': 'The site says you are banned from queues.',
  'LEFT QUEUE (PAUSED)': 'You left the queue.',
  'JOIN TIMEOUT (PAUSED)': 'Could not get into a queue in time.'
};

// Status icon: spinner while busy, pulsing dot when waiting/needs you, tick when done, none otherwise
function statusGlyph(text) {
  if (/JOINING|READYING|WAITING/.test(text)) return 'spin';
  if (text === 'IN QUEUE' || /MANUAL/.test(text)) return 'pulse';
  if (/READIED|FINISHED/.test(text)) return '✓';
  return ''; // PAUSED, STANDBY, BANNED, etc: no icon (the header dot already shows state)
}

// Short labels so the minimized pill never truncates
const PILL_LABELS = {
  'LEFT QUEUE (PAUSED)': 'LEFT QUEUE',
  'BANNED (PAUSED)': 'BANNED',
  'JOIN TIMEOUT (PAUSED)': 'TIMED OUT',
  'WAITING ON PLAYERS': 'WAITING',
  'READY UP (MANUAL)': 'READY UP!',
  'READYING UP...': 'READYING...',
  'JOINING QUEUE...': 'JOINING...',
  'PICKING PLAYERS': 'PICKING',
  'MATCH FINISHED': 'FINISHED',
};

// Match page phases, checked in order (first text match wins)
const MATCH_PHASES = [
  ['REJOIN QUEUE', 'MATCH FINISHED'],
  ['MAP VETO', 'MAP VETO'],
  ['MAP SELECT', 'MAP VETO'],
  ['PLAYER PICKER', 'PICKING PLAYERS'],
  ['LOCATION PICKER', 'SERVER VOTE']
];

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
      if (![250, 350, 500].includes(settings.delay)) settings.delay = 350;
      if (!SIZE_SCALE[settings.size]) settings.size = 'S';
      if (![0, 1, 2, 5].includes(settings.joinTimeoutMin)) settings.joinTimeoutMin = 5;
      if (FADE_OPACITY[settings.fadeLevel] === undefined) settings.fadeLevel = 'dim';
      if (settings.hudSide !== 'left' && settings.hudSide !== 'right') settings.hudSide = 'left';
      isAutoReadyEnabled = settings.autoReady;
      clickIntervalMs = settings.delay;
      isMinimized = settings.minimized;
      isBotEnabled = settings.enabled === true;
      currentStatus = isBotEnabled
        ? { text: 'STANDBY', color: '#94a3b8' }
        : { text: 'PAUSED', color: '#ef4444' };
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
  pauseReason = null;
  saveSettings({ enabled: isBotEnabled });
  if (!isBotEnabled) joinDeadline = null;
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(isBotEnabled ? 'STANDBY' : 'PAUSED', isBotEnabled ? '#94a3b8' : '#ef4444');
}

function pauseBot(reasonText) {
  isBotEnabled = false;
  saveSettings({ enabled: false });
  pauseReason = PAUSE_REASONS[reasonText] || null;
  joinDeadline = null;
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(reasonText || 'PAUSED', '#ef4444');
  if (isMinimized) { // expand so the reason banner and Resume button are visible
    isMinimized = false;
    saveSettings({ minimized: false });
    if (hudApi) hudApi.refresh();
  }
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
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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

  // --- Positioning ---
  // The HUD is anchored to the BOTTOM edge plus the left or right edge, and scaled from that
  // corner. Anchoring (instead of saved pixel coordinates) keeps it docked at any zoom or
  // window size, and makes minimize/expand/size changes grow upward from the bottom.
  let snapTimer = null;
  let isDragging = false;

  function applyAnchor(side) {
    css(hud, {
      top: 'auto',
      bottom: `${DOCK_PAD.bottom}px`,
      left: side === 'left' ? `${DOCK_PAD.left}px` : 'auto',
      right: side === 'right' ? `${DOCK_PAD.right}px` : 'auto',
      transformOrigin: `bottom ${side}`
    });
  }

  function applySize() {
    hud.style.transform = `scale(${SIZE_SCALE[settings.size] || 1})`;
  }

  // Free positioning, used only while dragging (transform origin is top-left then)
  function clampPosition(left, top) {
    const pad = 12;
    const r = hud.getBoundingClientRect();
    const maxLeft = Math.max(pad, window.innerWidth - r.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - r.height - pad);
    const safeLeft = Math.round(Math.min(Math.max(pad, left), maxLeft));
    const safeTop = Math.round(Math.min(Math.max(pad, top), maxTop));
    css(hud, { left: `${safeLeft}px`, top: `${safeTop}px`, bottom: 'auto', right: 'auto' });
  }

  function resetToDefault() {
    clearTimeout(snapTimer);
    saveSettings({ hudSide: 'left' });
    applyAnchor('left');
  }

  // On release: glide to the nearest bottom corner, then switch back to the bottom anchor
  function snapToCorner() {
    const rect = hud.getBoundingClientRect();
    const side = rect.left + rect.width / 2 < window.innerWidth / 2 ? 'left' : 'right';
    const targetLeft = side === 'left' ? DOCK_PAD.left : window.innerWidth - rect.width - DOCK_PAD.right;
    const targetTop = window.innerHeight - rect.height - DOCK_PAD.bottom;

    hud.style.transition = `${BASE_TRANSITION}, left 0.2s ease, top 0.2s ease`;
    css(hud, { left: `${targetLeft}px`, top: `${targetTop}px`, right: 'auto', bottom: 'auto' });
    saveSettings({ hudSide: side });

    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => {
      hud.style.transition = BASE_TRANSITION;
      if (!isDragging) applyAnchor(settings.hudSide);
    }, 230);
  }

  // --- Idle fade ---
  let fadeTimer = null;
  let hovering = false;

  function wake(ms = 2500) {
    clearTimeout(fadeTimer);
    hud.style.opacity = '1';
    if (hovering || isDragging || settings.fadeLevel === 'off') return;
    fadeTimer = setTimeout(() => { hud.style.opacity = String(FADE_OPACITY[settings.fadeLevel]); }, ms);
  }

  hud.addEventListener('mouseenter', () => { hovering = true; wake(); });
  hud.addEventListener('mouseleave', () => { hovering = false; wake(1200); });

  // Small icon next to a status: spinner while busy, pulsing dot, tick, or hidden
  function makeStatusIcon(size) {
    const el = document.createElement('span');
    css(el, {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: `${size}px`,
      height: `${size}px`,
      flexShrink: '0',
      fontSize: `${size}px`,
      fontWeight: '800',
      lineHeight: '1',
      boxSizing: 'border-box'
    });
    let anim = null;
    return {
      el,
      set(glyph, color) {
        if (anim) { anim.cancel(); anim = null; }
        el.style.display = glyph ? 'inline-flex' : 'none';
        el.style.color = color;
        if (glyph === 'spin' && !reduceMotion) {
          el.innerText = '';
          css(el, { border: `2px solid ${color}`, borderTopColor: 'transparent', borderRadius: '50%', backgroundColor: 'transparent' });
          anim = el.animate(
            [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
            { duration: 800, iterations: Infinity, easing: 'linear' }
          );
        } else if (glyph === 'pulse') {
          el.innerText = '';
          css(el, { border: 'none', borderRadius: '50%', backgroundColor: color });
          if (!reduceMotion) {
            anim = el.animate(
              [
                { transform: 'scale(0.4)', opacity: 0.5 },
                { transform: 'scale(0.8)', opacity: 1 },
                { transform: 'scale(0.4)', opacity: 0.5 }
              ],
              { duration: 1400, iterations: Infinity, easing: 'ease-in-out' }
            );
          }
        } else {
          css(el, { border: 'none', borderRadius: '0', backgroundColor: 'transparent' });
          el.innerText = glyph === 'spin' ? '…' : glyph;
        }
      }
    };
  }

  // Small press-in effect for clickable things
  function addPress(el) {
    const up = () => { el.style.transform = ''; };
    el.addEventListener('mousedown', () => { el.style.transform = 'scale(0.97)'; });
    el.addEventListener('mouseup', up);
    el.addEventListener('mouseleave', up);
  }

  // --- Small icon buttons (gear, minimize) ---
  function makeIconBtn(text, tip) {
    const btn = document.createElement('button');
    btn.innerText = text;
    btn.title = tip;
    let active = false;
    let hover = false;
    css(btn, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: '24px',
      height: '24px',
      flexShrink: '0',
      borderRadius: '6px',
      borderWidth: '1px',
      borderStyle: 'solid',
      cursor: 'pointer',
      fontSize: '14px',
      fontWeight: 'bold',
      padding: '0',
      lineHeight: '1',
      transition: 'all 0.15s ease'
    });
    function paint() {
      const on = hover || active;
      css(btn, {
        backgroundColor: on ? 'rgba(56, 189, 248, 0.25)' : 'rgba(255, 255, 255, 0.08)',
        borderColor: on ? '#38bdf8' : 'rgba(255, 255, 255, 0.18)',
        color: on ? '#38bdf8' : '#f1f5f9'
      });
    }
    btn.addEventListener('mouseenter', () => { hover = true; paint(); });
    btn.addEventListener('mouseleave', () => { hover = false; paint(); });
    paint();
    addPress(btn);
    return { btn, setActive(v) { active = v; paint(); } };
  }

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

  // Shows the click speed, or the join-timeout countdown while it is running
  const pillSpeed = document.createElement('span');
  css(pillSpeed, { fontSize: '11px', fontWeight: '800', color: '#38bdf8', fontFamily: 'monospace', flexShrink: '0' });

  // "AR" tag: shown on the minimized pill while auto Ready Up is on
  const pillAuto = document.createElement('span');
  pillAuto.innerText = 'AR';
  pillAuto.title = 'Auto Ready Up is on';
  css(pillAuto, {
    display: 'none',
    flexShrink: '0',
    fontSize: '10px',
    fontWeight: '800',
    padding: '1px 5px',
    borderRadius: '4px',
    color: '#4ade80',
    backgroundColor: 'rgba(34, 197, 94, 0.2)',
    border: '1px solid rgba(34, 197, 94, 0.4)'
  });

  const pillIcon = makeStatusIcon(12);
  pill.appendChild(pillIcon.el);
  pill.appendChild(pillText);
  pill.appendChild(pillAuto);
  pill.appendChild(pillSpeed);

  // Right-click the minimized pill to start/stop the bot
  pill.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    toggleBot();
  });

  titleGroup.appendChild(pulseDot);
  titleGroup.appendChild(title);
  titleGroup.appendChild(pill);

  const gear = makeIconBtn('⚙', 'Settings');
  const min = makeIconBtn('−', 'Minimize');
  min.btn.id = 'aq-min-btn';

  const buttonGroup = document.createElement('div');
  css(buttonGroup, { display: 'flex', alignItems: 'center', gap: '6px', flexShrink: '0' });
  buttonGroup.appendChild(gear.btn);
  buttonGroup.appendChild(min.btn);

  header.appendChild(titleGroup);
  header.appendChild(buttonGroup);

  // --- Dragging (snaps to the nearest bottom corner on release) ---
  let moved = false;
  let offsetX = 0, offsetY = 0;

  header.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || buttonGroup.contains(e.target)) return;
    clearTimeout(snapTimer);
    isDragging = true;
    moved = false;
    header.style.cursor = 'grabbing';
    const rect = hud.getBoundingClientRect();
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;
    // Switch to top-left positioning at the exact same visual spot while dragging
    css(hud, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      right: 'auto',
      bottom: 'auto',
      transformOrigin: 'top left'
    });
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
    else applyAnchor(settings.hudSide); // plain click: go back to the bottom anchor
    wake(1200);
  }, { signal });

  header.addEventListener('dblclick', resetToDefault);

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
    gap: '10px',
    overflow: 'hidden',
    transition: reduceMotion ? 'none' : 'max-height 0.28s ease, opacity 0.2s ease, padding 0.28s ease, visibility 0.28s'
  });

  let settingsOpen = false;

  function closeSettings() {
    settingsOpen = false;
    paintSettings();
    gear.setActive(false);
  }

  // Close the settings panel on a click outside the HUD or on Esc
  window.addEventListener('mousedown', (e) => {
    if (settingsOpen && !hud.contains(e.target)) closeSettings();
  }, { signal });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && settingsOpen) closeSettings();
  }, { signal });

  function applyMinimized() {
    if (isMinimized && settingsOpen) closeSettings();
    css(body, isMinimized
      ? { maxHeight: '0px', opacity: '0', visibility: 'hidden', paddingTop: '0px', paddingBottom: '0px' }
      : { maxHeight: '700px', opacity: '1', visibility: 'visible', paddingTop: '12px', paddingBottom: '12px' });
    gear.btn.style.display = isMinimized ? 'none' : 'flex';
    min.btn.innerText = isMinimized ? '+' : '−';
    min.btn.title = isMinimized ? 'Expand' : 'Minimize';
    title.style.display = isMinimized ? 'none' : 'inline';
    pill.style.display = isMinimized ? 'flex' : 'none';
    header.style.borderRadius = isMinimized ? '11px' : '11px 11px 0 0';
    header.style.borderBottom = isMinimized ? 'none' : '1px solid rgba(255, 255, 255, 0.08)';
  }

  // The HUD is anchored to the bottom, so it collapses down and expands upward on its own
  min.btn.addEventListener('click', (e) => {
    e.stopPropagation();
    isMinimized = !isMinimized;
    saveSettings({ minimized: isMinimized });
    applyMinimized();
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

  // Join-timeout countdown (hidden unless the timeout is running)
  const timerRow = document.createElement('div');
  timerRow.title = 'The bot stops itself if it cannot get into the queue before this runs out';
  css(timerRow, {
    display: 'none',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: '4px'
  });

  const timerLabel = document.createElement('span');
  timerLabel.innerText = 'JOIN TIMEOUT';
  css(timerLabel, { fontSize: '11px', fontWeight: '700', letterSpacing: '0.5px', color: '#cbd5e1' });

  const timerVal = document.createElement('span');
  css(timerVal, { fontSize: '12px', fontWeight: '800', color: '#eab308', fontFamily: 'monospace' });

  timerRow.appendChild(timerLabel);
  timerRow.appendChild(timerVal);

  // Countdown bar: drains during the Ready Up delay and the join timeout
  const barTrack = document.createElement('div');
  css(barTrack, {
    display: 'none',
    height: '3px',
    marginTop: '6px',
    borderRadius: '2px',
    overflow: 'hidden',
    backgroundColor: 'rgba(255, 255, 255, 0.08)'
  });
  const barFill = document.createElement('div');
  css(barFill, {
    height: '100%',
    width: '100%',
    borderRadius: '2px',
    transition: reduceMotion ? 'none' : 'width 0.2s linear'
  });
  barTrack.appendChild(barFill);

  statusBlock.appendChild(statusLabel);
  const statusIcon = makeStatusIcon(14);
  const statusRow = document.createElement('div');
  css(statusRow, { display: 'flex', alignItems: 'center', gap: '7px' });
  statusRow.appendChild(statusIcon.el);
  statusRow.appendChild(statusVal);
  statusBlock.appendChild(statusRow);
  statusBlock.appendChild(timerRow);
  statusBlock.appendChild(barTrack);

  // Pause banner: why the bot auto-paused, with a Resume button
  const banner = document.createElement('div');
  css(banner, {
    display: 'none',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
    marginTop: '6px'
  });
  const bannerText = document.createElement('span');
  css(bannerText, { fontSize: '11px', fontWeight: '600', lineHeight: '1.3', color: '#fca5a5' });
  const resumeBtn = document.createElement('button');
  resumeBtn.innerText = 'RESUME';
  css(resumeBtn, {
    flexShrink: '0',
    padding: '4px 8px',
    fontSize: '11px',
    fontWeight: '800',
    letterSpacing: '0.5px',
    borderRadius: '4px',
    cursor: 'pointer',
    transition: 'all 0.15s ease',
    color: '#4ade80',
    backgroundColor: 'rgba(34, 197, 94, 0.2)',
    border: '1px solid rgba(34, 197, 94, 0.4)'
  });
  addPress(resumeBtn);
  resumeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleBot();
  });
  banner.appendChild(bannerText);
  banner.appendChild(resumeBtn);
  statusBlock.appendChild(banner);

  let lastTimerKey = null;
  function renderTimer(force) {
    // Bar: Ready Up delay first, else the join timeout
    let frac = null;
    let barColor = '#eab308';
    if (readyClickAt !== null && readyDelayMs > 0) {
      frac = (readyClickAt - Date.now()) / readyDelayMs;
    } else if (joinDeadline !== null && settings.joinTimeoutMin > 0) {
      frac = (joinDeadline - Date.now()) / (settings.joinTimeoutMin * 60000);
      barColor = '#38bdf8';
    }
    if (frac === null) {
      barTrack.style.display = 'none';
      barFill.style.width = '100%';
    } else {
      barTrack.style.display = 'block';
      barFill.style.width = `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%`;
      barFill.style.backgroundColor = barColor;
    }

    let text = null;
    if (joinDeadline !== null) {
      const secs = Math.max(0, Math.ceil((joinDeadline - Date.now()) / 1000));
      text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    }
    const key = `${text}|${clickIntervalMs}`;
    if (!force && key === lastTimerKey) return;
    lastTimerKey = key;

    if (text) {
      timerRow.style.display = 'flex';
      timerVal.innerText = text;
      pillSpeed.innerText = text;
      pillSpeed.style.color = '#eab308';
    } else {
      timerRow.style.display = 'none';
      pillSpeed.innerText = `${clickIntervalMs}ms`;
      pillSpeed.style.color = '#38bdf8';
    }
  }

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

  addPress(toggleBtn);

  let pulseAnim = null;
  function syncPulse() {
    if (isBotEnabled && !reduceMotion) {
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
    const glyph = statusGlyph(currentStatus.text);
    statusIcon.set(glyph, tone);
    pillIcon.set(glyph === 'pulse' ? '' : glyph, tone); // header dot already pulses when minimized

    if (flash) {
      if (!reduceMotion) {
        const frames = [{ opacity: 0.25 }, { opacity: 1 }];
        statusVal.animate(frames, { duration: 300, easing: 'ease-out' });
        pillText.animate(frames, { duration: 300, easing: 'ease-out' });
      }
      wake(3000);
    }
  }

  renderToggleState = function () {
    if (isBotEnabled) {
      toggleBtn.innerText = 'ONLINE / READY';
      toggleBtn.style.backgroundColor = '#16a34a';
      toggleBtn.style.boxShadow = '0 0 12px rgba(34, 197, 94, 0.4)';
    } else {
      toggleBtn.innerText = 'OFFLINE / PAUSED';
      toggleBtn.style.backgroundColor = '#dc2626';
      toggleBtn.style.boxShadow = '0 0 12px rgba(220, 38, 38, 0.4)';
    }
    banner.style.display = !isBotEnabled && pauseReason ? 'flex' : 'none';
    bannerText.innerText = pauseReason || '';
    syncPulse();
    renderStatus(false);
  };

  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleBot();
  });

  // --- Auto Ready-Up row ---
  const readyRow = document.createElement('div');
  readyRow.title = 'AUTO: clicks Ready Up for you after a short random delay. MANUAL: you click it yourself.';
  css(readyRow, {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '7px 10px',
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    borderRadius: '6px',
    border: '1px solid rgba(255, 255, 255, 0.08)',
    cursor: 'pointer'
  });

  readyRow.style.transition = 'transform 0.1s ease';
  addPress(readyRow);

  const readyLabel = document.createElement('span');
  readyLabel.innerText = 'AUTO READY-UP';
  css(readyLabel, { fontSize: '11px', fontWeight: '700', letterSpacing: '0.5px', color: '#e2e8f0' });

  const readyBadge = document.createElement('span');
  css(readyBadge, { fontSize: '11px', fontWeight: '800', padding: '2px 8px', borderRadius: '4px' });

  function renderReadyState() {
    pillAuto.style.display = isAutoReadyEnabled ? 'inline-block' : 'none';
    if (isAutoReadyEnabled) {
      readyBadge.innerText = 'AUTO';
      css(readyBadge, {
        backgroundColor: 'rgba(34, 197, 94, 0.2)',
        color: '#4ade80',
        border: '1px solid rgba(34, 197, 94, 0.4)'
      });
    } else {
      readyBadge.innerText = 'MANUAL';
      css(readyBadge, {
        backgroundColor: 'rgba(148, 163, 184, 0.15)',
        color: '#cbd5e1',
        border: '1px solid rgba(148, 163, 184, 0.3)'
      });
    }
  }

  readyRow.addEventListener('click', (e) => {
    e.stopPropagation();
    isAutoReadyEnabled = !isAutoReadyEnabled;
    saveSettings({ autoReady: isAutoReadyEnabled });
    renderReadyState();
  });

  readyRow.appendChild(readyLabel);
  readyRow.appendChild(readyBadge);

  // --- Segmented control helper (used by the settings panel) ---
  function makeSegmented(items, onPick) {
    const bar = document.createElement('div');
    css(bar, {
      display: 'grid',
      gridTemplateColumns: `repeat(${items.length}, 1fr)`,
      padding: '2px',
      backgroundColor: 'rgba(0, 0, 0, 0.35)',
      border: '1px solid rgba(255, 255, 255, 0.08)',
      borderRadius: '8px',
      gap: '2px'
    });

    const buttons = items.map(({ label, value, tip }) => {
      const btn = document.createElement('button');
      btn.innerText = label;
      if (tip) btn.title = tip;
      css(btn, {
        padding: '6px 0',
        fontSize: '12px',
        border: 'none',
        borderRadius: '6px',
        cursor: 'pointer',
        transition: 'all 0.15s ease',
        fontFamily: 'inherit',
        letterSpacing: '0.3px'
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onPick(value);
      });
      addPress(btn);
      bar.appendChild(btn);
      return { btn, value };
    });

    function setActive(active) {
      buttons.forEach(({ btn, value }) => {
        if (value === active) {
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

    return { bar, setActive };
  }

  function makeSectionHeader(text) {
    const row = document.createElement('div');
    css(row, { display: 'flex', justifyContent: 'space-between', alignItems: 'center' });
    const label = document.createElement('span');
    label.innerText = text;
    css(label, { fontSize: '11px', fontWeight: '800', color: '#cbd5e1', letterSpacing: '0.5px' });
    row.appendChild(label);
    return { row, label };
  }

  // --- Settings panel (opened with the gear) ---
  const settingsPanel = document.createElement('div');
  css(settingsPanel, {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    overflow: 'hidden',
    borderTopStyle: 'solid',
    borderTopColor: 'rgba(255, 255, 255, 0.08)',
    transition: reduceMotion ? 'none' : 'max-height 0.25s ease, opacity 0.2s ease, padding 0.25s ease, margin 0.25s ease, border-width 0.25s ease, visibility 0.25s'
  });

  // Slides open/closed (a negative margin cancels the body gap while closed)
  function paintSettings() {
    css(settingsPanel, settingsOpen
      ? { maxHeight: '400px', opacity: '1', visibility: 'visible', paddingTop: '10px', marginTop: '0px', borderTopWidth: '1px' }
      : { maxHeight: '0px', opacity: '0', visibility: 'hidden', paddingTop: '0px', marginTop: '-10px', borderTopWidth: '0px' });
  }
  paintSettings();

  // Size
  const sizeSection = document.createElement('div');
  css(sizeSection, { display: 'flex', flexDirection: 'column', gap: '6px' });
  sizeSection.title = 'HUD size';

  const sizeHeader = makeSectionHeader('SIZE');
  const sizeSeg = makeSegmented(
    [
      { label: 'S', value: 'S', tip: 'Small' },
      { label: 'M', value: 'M', tip: 'Medium' },
      { label: 'L', value: 'L', tip: 'Large' }
    ],
    (v) => {
      saveSettings({ size: v });
      applySize();
      sizeSeg.setActive(v);
    }
  );
  sizeSection.appendChild(sizeHeader.row);
  sizeSection.appendChild(sizeSeg.bar);

  // Click speed
  const speedSection = document.createElement('div');
  css(speedSection, { display: 'flex', flexDirection: 'column', gap: '6px' });
  speedSection.title = 'Minimum delay between Play clicks. Lower = faster.';

  const speedHeader = makeSectionHeader('CLICK SPEED');
  const activeLabel = document.createElement('span');
  activeLabel.id = 'aq-active-speed-text';
  css(activeLabel, { fontSize: '12px', fontWeight: '800', color: '#38bdf8', fontFamily: 'monospace' });
  speedHeader.row.appendChild(activeLabel);

  const speedSeg = makeSegmented(
    [250, 350, 500].map((ms) => ({ label: `${ms}ms`, value: ms, tip: `Wait ${ms}ms between Play clicks` })),
    (ms) => updateActiveSpeed(ms)
  );
  speedSection.appendChild(speedHeader.row);
  speedSection.appendChild(speedSeg.bar);

  // Join timeout
  const timeoutSection = document.createElement('div');
  css(timeoutSection, { display: 'flex', flexDirection: 'column', gap: '6px' });
  timeoutSection.title = 'Stop the bot if it cannot get into the queue in this time';

  const timeoutSeg = makeSegmented(
    [
      { label: '1m', value: 1 },
      { label: '2m', value: 2 },
      { label: '5m', value: 5 },
      { label: 'Off', value: 0 }
    ],
    (v) => {
      saveSettings({ joinTimeoutMin: v });
      joinDeadline = null; // restarts on the next Play click
      timeoutSeg.setActive(v);
    }
  );
  timeoutSection.appendChild(makeSectionHeader('JOIN TIMEOUT').row);
  timeoutSection.appendChild(timeoutSeg.bar);

  // Idle fade level
  const fadeSection = document.createElement('div');
  css(fadeSection, { display: 'flex', flexDirection: 'column', gap: '6px' });
  fadeSection.title = 'How much the HUD dims when idle';

  const fadeSeg = makeSegmented(
    [
      { label: 'Off', value: 'off', tip: 'Never dim' },
      { label: 'Dim', value: 'dim', tip: 'Dim to 40%' },
      { label: 'Faint', value: 'faint', tip: 'Dim to 15%' }
    ],
    (v) => {
      saveSettings({ fadeLevel: v });
      fadeSeg.setActive(v);
      wake();
    }
  );
  fadeSection.appendChild(makeSectionHeader('IDLE FADE').row);
  fadeSection.appendChild(fadeSeg.bar);

  settingsPanel.appendChild(sizeSection);
  settingsPanel.appendChild(speedSection);
  settingsPanel.appendChild(timeoutSection);
  settingsPanel.appendChild(fadeSection);

  // Reset the HUD options (not the bot on/off state or match tracking)
  const resetBtn = document.createElement('button');
  resetBtn.innerText = 'RESET SETTINGS';
  resetBtn.title = 'Restore size, speed, timeout, toggles and position to defaults';
  css(resetBtn, {
    width: '100%',
    padding: '7px 0',
    fontSize: '11px',
    fontWeight: '800',
    letterSpacing: '0.5px',
    borderRadius: '6px',
    border: '1px solid rgba(255, 255, 255, 0.18)',
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    color: '#cbd5e1',
    cursor: 'pointer',
    transition: 'all 0.15s ease'
  });
  resetBtn.addEventListener('mouseenter', () => css(resetBtn, { borderColor: '#ef4444', color: '#ef4444' }));
  resetBtn.addEventListener('mouseleave', () => css(resetBtn, { borderColor: 'rgba(255, 255, 255, 0.18)', color: '#cbd5e1' }));
  resetBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const patch = {};
    ['autoReady', 'delay', 'size', 'minimized', 'hudSide', 'joinTimeoutMin', 'fadeLevel']
      .forEach((k) => { patch[k] = DEFAULTS[k]; });
    saveSettings(patch);
    isAutoReadyEnabled = settings.autoReady;
    clickIntervalMs = settings.delay;
    isMinimized = settings.minimized;
    refresh();
  });
  addPress(resetBtn);
  settingsPanel.appendChild(resetBtn);

  function updateActiveSpeed(ms, persist = true) {
    clickIntervalMs = ms;
    if (persist) saveSettings({ delay: ms });
    activeLabel.innerText = `${ms}ms`;
    speedSeg.setActive(ms);
    renderTimer(true);
  }

  gear.btn.addEventListener('click', (e) => {
    e.stopPropagation();
    settingsOpen = !settingsOpen;
    paintSettings();
    gear.setActive(settingsOpen);
  });

  // --- Assemble ---
  body.appendChild(statusBlock);
  body.appendChild(toggleBtn);
  body.appendChild(readyRow);
  body.appendChild(settingsPanel);

  hud.appendChild(header);
  hud.appendChild(body);

  // Apply saved state, then dock to the saved bottom corner (no size math needed)
  applyMinimized();
  applySize();
  applyAnchor(settings.hudSide);
  document.body.appendChild(hud);

  // Remaining initial renders
  renderReadyState();
  sizeSeg.setActive(settings.size);
  timeoutSeg.setActive(settings.joinTimeoutMin);
  fadeSeg.setActive(settings.fadeLevel);
  updateActiveSpeed(clickIntervalMs, false);
  renderToggleState();
  // Re-apply every saved setting to the HUD (used when another tab changes them)
  function refresh() {
    applyMinimized();
    applySize();
    if (!isDragging) applyAnchor(settings.hudSide);
    renderReadyState();
    sizeSeg.setActive(settings.size);
    timeoutSeg.setActive(settings.joinTimeoutMin);
    updateActiveSpeed(clickIntervalMs, false);
    fadeSeg.setActive(settings.fadeLevel);
    wake(3000);
  }
  hudApi = { renderStatus, renderTimer, refresh };

  // Entrance: fade and slide up on load
  if (!reduceMotion) {
    const k = SIZE_SCALE[settings.size] || 1;
    hud.animate(
      [
        { opacity: 0, transform: `translateY(14px) scale(${k})` },
        { opacity: 1, transform: `scale(${k})` }
      ],
      { duration: 350, easing: 'ease-out' }
    );
  }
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

// --- Match page helpers ---
function currentMatchId() {
  const m = window.location.pathname.match(/\/match\/(\d+)/);
  return m ? m[1] : null;
}

function detectMatchPhase() {
  const text = (document.body ? document.body.innerText : '').toUpperCase();
  for (const [needle, label] of MATCH_PHASES) {
    if (text.includes(needle)) return label;
  }
  return 'IN MATCH';
}

// --- Single Main Loop ---
function runTick() {
  const onMatch = window.location.pathname.includes('/match/');
  const readyBtn = findReadyButton();

  if (!readyBtn) {
    // Reset ready state whenever the modal is gone (runs regardless of bot state)
    hasClickedReadyUp = false;
    readyClickAt = null;
  }

  // The join timeout only runs while the bot is actively trying to join from the queue page
  if (onMatch || readyBtn || !isBotEnabled) joinDeadline = null;

  // Match pages: never press Play here. Only status, plus Ready Up when its button is showing
  // (then fall through to the shared Ready Up handling below).
  if (onMatch && !readyBtn) {
    if (isBotEnabled) {
      const phase = detectMatchPhase();
      updateHUDStatus(phase, phase === 'MATCH FINISHED' ? '#22c55e' : '#38bdf8');
    }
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
        readyDelayMs = randomBetween(READY_DELAY_MIN, READY_DELAY_MAX);
        readyClickAt = now + readyDelayMs;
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

  // Already searching: the join timeout resets
  const queueArea = document.querySelector('main, .queue-container, #root, #app') || document.body;
  if (queueArea.innerText.includes('Cancel Search')) {
    joinDeadline = null;
    updateHUDStatus('IN QUEUE', '#38bdf8');
    return;
  }

  // Join timeout: still not in a queue after 2 minutes of trying, so stop the bot
  const now = Date.now();
  if (joinDeadline !== null && now >= joinDeadline) {
    pauseBot('JOIN TIMEOUT (PAUSED)');
    return;
  }

  // Click Play (rate-limited)
  if (now - lastClickTime < clickIntervalMs) return;

  const playBtn = findPlayButton();
  if (playBtn) {
    if (joinDeadline === null && settings.joinTimeoutMin > 0) joinDeadline = now + settings.joinTimeoutMin * 60000; // first Play click starts the clock
    updateHUDStatus('JOINING QUEUE...', '#eab308');
    playBtn.click();
    lastClickTime = now;
  } else {
    updateHUDStatus('STANDBY', '#94a3b8');
  }
}

function tick() {
  runTick();
  if (hudApi) hudApi.renderTimer(false);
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

  // Live sync: follow any setting changed in another tab (our own writes already match, so they are skipped)
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      let changed = false;
      for (const [key, { newValue }] of Object.entries(changes)) {
        if (!(key in DEFAULTS) || newValue === undefined || settings[key] === newValue) continue;
        settings[key] = newValue;
        changed = true;
      }
      if (changed) {
        isAutoReadyEnabled = settings.autoReady;
        clickIntervalMs = settings.delay;
        isMinimized = settings.minimized;
        if (hudApi) hudApi.refresh();
      }
      const on = settings.enabled === true;
      if (on === isBotEnabled) return;
      isBotEnabled = on;
      pauseReason = null;
      if (!on) joinDeadline = null;
      if (typeof renderToggleState === 'function') renderToggleState();
      updateHUDStatus(on ? 'STANDBY' : 'PAUSED', on ? '#94a3b8' : '#ef4444');
    });
  } catch (err) {
    console.warn('[AutoQueue] Live sync unavailable:', err.message);
  }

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
