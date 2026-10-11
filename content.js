// --- Config ---
const READY_DELAY_MIN = 1500;     // ms, random ready-up delay range
const READY_DELAY_MAX = 3000;

const VOTE_SERVER = 'DUBAI';      // server the bot votes for
const VOTE_DELAY_MIN = 700;       // ms, random delay before voting
const VOTE_DELAY_MAX = 1500;
const MY_MATCH_WINDOW = 5 * 60 * 1000; // match must open within 5 min of the Ready Up modal

const SIZE_SCALE = { S: 0.85, M: 1, L: 1.2 };

const DEFAULTS = {
  enabled: false,     // bot on/off, persisted across refreshes
  joinTimeoutMin: 2,  // stop the bot if it can't get into the queue in this many minutes (0 = off)
  autoVote: true,     // auto-vote VOTE_SERVER on your match page
  idleFade: true,     // dim the HUD when idle
  autoReady: true,
  delay: 250,
  size: 'M',
  minimized: false,
  hudSide: 'left',    // which bottom corner the HUD is docked to: 'left' | 'right'
  lastReadyAt: 0,     // last time the Ready Up modal was seen
  boundReadyAt: 0,    // which Ready Up the stored match belongs to
  myMatchId: null,    // the match you were readied into
  votedMatchId: null  // last match the bot already voted in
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
let voteClickAt = null;   // timestamp when the delayed server vote should fire
let joinDeadline = null;  // timestamp when the join timeout stops the bot
let leftQueueSeen = false;
let banCount = 0;

let currentStatus = { text: 'PAUSED', color: '#ef4444' };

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
  'JOIN TIMEOUT (PAUSED)': 'TIMED OUT',
  'WAITING ON PLAYERS': 'WAITING',
  'READY UP (MANUAL)': 'READY UP!',
  'READYING UP...': 'READYING...',
  'JOINING QUEUE...': 'JOINING...',
  'PICKING PLAYERS': 'PICKING',
  'MATCH FINISHED': 'FINISHED',
  'VOTING SERVER...': 'VOTING...'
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
      if (![250, 350, 500].includes(settings.delay)) settings.delay = 250;
      if (!SIZE_SCALE[settings.size]) settings.size = 'M';
      if (![0, 1, 2, 5].includes(settings.joinTimeoutMin)) settings.joinTimeoutMin = 2;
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
  saveSettings({ enabled: isBotEnabled });
  if (!isBotEnabled) joinDeadline = null;
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(isBotEnabled ? 'STANDBY' : 'PAUSED', isBotEnabled ? '#94a3b8' : '#ef4444');
}

function pauseBot(reasonText) {
  isBotEnabled = false;
  saveSettings({ enabled: false });
  joinDeadline = null;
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
    if (hovering || isDragging || !settings.idleFade) return;
    fadeTimer = setTimeout(() => { hud.style.opacity = '0.4'; }, ms);
  }

  hud.addEventListener('mouseenter', () => { hovering = true; wake(); });
  hud.addEventListener('mouseleave', () => { hovering = false; wake(1200); });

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

  pill.appendChild(pillText);
  pill.appendChild(pillSpeed);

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
    if (buttonGroup.contains(e.target)) return;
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
    gap: '10px'
  });

  let settingsOpen = false;

  function applyMinimized() {
    body.style.display = isMinimized ? 'none' : 'flex';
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

  statusBlock.appendChild(statusLabel);
  statusBlock.appendChild(statusVal);
  statusBlock.appendChild(timerRow);

  let lastTimerKey = null;
  function renderTimer(force) {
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

  const readyLabel = document.createElement('span');
  readyLabel.innerText = 'AUTO READY-UP';
  css(readyLabel, { fontSize: '11px', fontWeight: '700', letterSpacing: '0.5px', color: '#e2e8f0' });

  const readyBadge = document.createElement('span');
  css(readyBadge, { fontSize: '11px', fontWeight: '800', padding: '2px 8px', borderRadius: '4px' });

  function renderReadyState() {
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
    display: 'none',
    flexDirection: 'column',
    gap: '10px',
    paddingTop: '10px',
    borderTop: '1px solid rgba(255, 255, 255, 0.08)'
  });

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

  // ON/OFF row for a boolean setting
  function makeToggleRow(labelText, tip, key, onChange) {
    const row = document.createElement('div');
    row.title = tip;
    css(row, { display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' });
    const label = document.createElement('span');
    label.innerText = labelText;
    css(label, { fontSize: '11px', fontWeight: '800', color: '#cbd5e1', letterSpacing: '0.5px' });
    const badge = document.createElement('span');
    css(badge, { fontSize: '11px', fontWeight: '800', padding: '2px 8px', borderRadius: '4px' });
    function paint() {
      const on = settings[key];
      badge.innerText = on ? 'ON' : 'OFF';
      css(badge, on
        ? { backgroundColor: 'rgba(34, 197, 94, 0.2)', color: '#4ade80', border: '1px solid rgba(34, 197, 94, 0.4)' }
        : { backgroundColor: 'rgba(148, 163, 184, 0.15)', color: '#cbd5e1', border: '1px solid rgba(148, 163, 184, 0.3)' });
    }
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      saveSettings({ [key]: !settings[key] });
      paint();
      if (onChange) onChange();
    });
    row.appendChild(label);
    row.appendChild(badge);
    paint();
    row.repaint = paint;
    return row;
  }

  const voteRow = makeToggleRow('AUTO VOTE SERVER', `Votes ${VOTE_SERVER} on your match page`, 'autoVote');
  const fadeRow = makeToggleRow('IDLE FADE', 'Dim the HUD when idle', 'idleFade', () => wake());

  settingsPanel.appendChild(sizeSection);
  settingsPanel.appendChild(speedSection);
  settingsPanel.appendChild(timeoutSection);
  settingsPanel.appendChild(voteRow);
  settingsPanel.appendChild(fadeRow);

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
    ['autoReady', 'delay', 'size', 'minimized', 'hudSide', 'joinTimeoutMin', 'autoVote', 'idleFade']
      .forEach((k) => { patch[k] = DEFAULTS[k]; });
    saveSettings(patch);
    isAutoReadyEnabled = settings.autoReady;
    clickIntervalMs = settings.delay;
    isMinimized = settings.minimized;
    refresh();
  });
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
    settingsPanel.style.display = settingsOpen ? 'flex' : 'none';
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
    voteRow.repaint();
    fadeRow.repaint();
    wake(3000);
  }
  hudApi = { renderStatus, renderTimer, refresh };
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

// Finds the leaf element whose text is exactly the server name (e.g. "Dubai").
// A click on it bubbles up to the card's own click handler.
function findServerCard() {
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('#aq-hud') || el.children.length > 0) continue;
    if ((el.textContent || '').trim().toUpperCase() !== VOTE_SERVER) continue;
    if (!isVisible(el)) continue;
    const btn = el.closest('button, [role="button"]');
    if (btn && !isUsable(btn)) return null; // card is disabled
    return el;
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

// The first match page opened shortly after a Ready Up modal is treated as YOUR match
function bindMyMatch() {
  const id = currentMatchId();
  if (!id) return;
  const fresh = Date.now() - settings.lastReadyAt < MY_MATCH_WINDOW;
  if (fresh && settings.boundReadyAt !== settings.lastReadyAt) {
    saveSettings({ myMatchId: id, boundReadyAt: settings.lastReadyAt });
    console.log(`[AutoQueue] Bound match ${id} as yours.`);
  }
}

let lastVoteNote = '';
function voteNote(msg) {
  if (msg === lastVoteNote) return;
  lastVoteNote = msg;
  console.log(`[AutoQueue] Vote skipped: ${msg}`);
}

// Votes for VOTE_SERVER once, only in your own match. Returns a status override or null.
function handleServerVote() {
  if (!settings.autoVote) return null;
  const id = currentMatchId();
  if (!id || settings.myMatchId !== id) {
    voteNote(`match ${id} is not bound as yours (myMatchId=${settings.myMatchId})`);
    return null; // not your match: never click
  }

  if (settings.votedMatchId === id) {
    return { text: `VOTED ${VOTE_SERVER}`, color: '#22c55e' };
  }

  const card = findServerCard();
  if (!card) {
    voteNote(`no usable "${VOTE_SERVER}" card found`);
    return null; // server not listed: do nothing
  }

  const now = Date.now();
  if (voteClickAt === null) {
    voteClickAt = now + randomBetween(VOTE_DELAY_MIN, VOTE_DELAY_MAX);
  }
  if (now < voteClickAt) return { text: 'VOTING SERVER...', color: '#eab308' };

  card.click();
  voteClickAt = null;
  saveSettings({ votedMatchId: id });
  console.log(`[AutoQueue] Voted ${VOTE_SERVER} in match ${id}.`);
  return { text: `VOTED ${VOTE_SERVER}`, color: '#22c55e' };
}

// --- Single Main Loop ---
function runTick() {
  const onMatch = window.location.pathname.includes('/match/');
  const readyBtn = findReadyButton();

  if (!readyBtn) {
    // Reset ready state whenever the modal is gone (runs regardless of bot state)
    hasClickedReadyUp = false;
    readyClickAt = null;
  } else if (Date.now() - settings.lastReadyAt > 5000) {
    // Remember when Ready Up last appeared (manual or auto), used to recognise your match
    saveSettings({ lastReadyAt: Date.now() });
  }

  // The join timeout only runs while the bot is actively trying to join from the queue page
  if (onMatch || readyBtn || !isBotEnabled) joinDeadline = null;

  // Match pages: never press Play here. Only status, the one-time server vote, and Ready Up
  // (when a Ready Up button is showing, fall through to the shared Ready Up handling below).
  if (onMatch && !readyBtn) {
    bindMyMatch();
    if (isBotEnabled) {
      const phase = detectMatchPhase();
      let text = phase;
      let color = phase === 'MATCH FINISHED' ? '#22c55e' : '#38bdf8';

      if (phase === 'SERVER VOTE') {
        const v = handleServerVote();
        if (v) { text = v.text; color = v.color; }
      } else {
        voteClickAt = null;
      }
      updateHUDStatus(text, color);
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
