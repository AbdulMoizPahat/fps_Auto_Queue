// --- State & Storage ---
let isBotEnabled = localStorage.getItem('fpschallenge_autoqueue_enabled') !== 'false';
let isAutoReadyEnabled = localStorage.getItem('fpschallenge_autoready_enabled') !== 'false';
let clickIntervalMs = parseInt(localStorage.getItem('fpschallenge_queue_delay') || '250', 10);
let isMinimized = localStorage.getItem('fpschallenge_panel_minimized') === 'true';
let lastClickTime = 0;
let isScanning = false;
let hasClickedReadyUp = false;
let hasVotedLocation = false;

// Fallback to 250ms if an unsupported value was stored previously
if (![250, 350, 500].includes(clickIntervalMs)) {
  clickIntervalMs = 250;
  localStorage.setItem('fpschallenge_queue_delay', '250');
}

let renderToggleState = null;
const baseTitle = 'FPSChallenge';
let currentDesiredTitle = '';
let isSelfUpdatingTitle = false;

function pauseBot(reasonText) {
  isBotEnabled = false;
  localStorage.setItem('fpschallenge_autoqueue_enabled', 'false');
  if (typeof renderToggleState === 'function') {
    renderToggleState();
  }
  updateHUDStatus(reasonText || 'PAUSED', '#ef4444');
  console.log(`[AutoQueue] Auto-paused: ${reasonText}`);
}

// --- Anti-Flicker Title Manager ---
function setForcedTitle(newTitle) {
  currentDesiredTitle = newTitle;
  if (document.title !== newTitle) {
    isSelfUpdatingTitle = true;
    document.title = newTitle;
    isSelfUpdatingTitle = false;
  }
}

function initTitleLock() {
  const titleEl = document.querySelector('title');
  if (!titleEl) {
    setTimeout(initTitleLock, 200);
    return;
  }

  const titleObserver = new MutationObserver(() => {
    if (isSelfUpdatingTitle) return;
    if (currentDesiredTitle && document.title !== currentDesiredTitle) {
      isSelfUpdatingTitle = true;
      document.title = currentDesiredTitle;
      isSelfUpdatingTitle = false;
    }
  });

  titleObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });
}
initTitleLock();

// --- Live Tab Title Queue Counter ---
function syncTabTitle() {
  const currentPath = window.location.pathname;

  // 1. Ready-Up Pop-up State
  if (hasClickedReadyUp || (document.body && document.body.innerText.includes('READY UP'))) {
    setForcedTitle(`🚨 [READY UP!] ${baseTitle}`);
    return;
  }

  // 2. Active Match Page State
  if (currentPath.includes('/match/')) {
    setForcedTitle(`🎮 [IN MATCH] ${baseTitle}`);
    return;
  }

  // 3. Queue Page State: Extract from tabular-nums
  const spans = document.querySelectorAll('span.tabular-nums');
  if (spans.length >= 2) {
    const queueVal = (spans[1].innerText || '').trim();
    if (/^\d+$/.test(queueVal)) {
      setForcedTitle(`[${queueVal}/10] ${baseTitle}`);
      return;
    }
  }

  setForcedTitle(baseTitle);
}

setInterval(syncTabTitle, 150);

// --- Auto Server Location Voter (Dubai) ---
function handleServerLocationVoting() {
  const bodyText = document.body ? document.body.innerText : '';

  // Only run if the modal is currently active on screen
  if (!bodyText.includes('Location Voting')) {
    hasVotedLocation = false;
    return;
  }

  if (hasVotedLocation) return;

  // Find clickable elements or cards inside the Location Voting modal
  const candidates = document.querySelectorAll('button, div[role="button"], div.cursor-pointer, div');
  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i];
    if (el.closest('#aq-hud')) continue;

    const txt = (el.innerText || '').trim();
    
    // Target Dubai location card specifically
    if (txt.includes('Dubai, United Arab Emirates') || txt.includes('Dubai')) {
      const clickTarget = el.closest('button, div[role="button"], div.cursor-pointer') || el;
      if (clickTarget && clickTarget.offsetParent !== null) {
        clickTarget.click();
        hasVotedLocation = true;
        updateHUDStatus('VOTED DUBAI', '#22c55e');
        console.log('[AutoQueue] Successfully auto-voted for Dubai server.');
        break;
      }
    }
  }
}

// Check for Location Voting modal every 200ms
setInterval(handleServerLocationVoting, 200);

// --- Floating HUD UI with Viewport Clamping ---
function createControlPanel() {
  if (document.getElementById('aq-hud')) return;

  const hud = document.createElement('div');
  hud.id = 'aq-hud';
  hud.style.position = 'fixed';
  hud.style.zIndex = '9999999';
  hud.style.width = '230px';
  hud.style.backgroundColor = 'rgba(13, 17, 23, 0.95)';
  hud.style.backdropFilter = 'blur(12px)';
  hud.style.border = '1px solid rgba(56, 189, 248, 0.3)';
  hud.style.borderRadius = '12px';
  hud.style.boxShadow = '0 10px 30px rgba(0, 0, 0, 0.8), 0 0 15px rgba(56, 189, 248, 0.15)';
  hud.style.fontFamily = 'Inter, -apple-system, system-ui, sans-serif';
  hud.style.color = '#e2e8f0';
  hud.style.userSelect = 'none';
  hud.style.boxSizing = 'border-box';

  const savedLeft = localStorage.getItem('fpschallenge_hud_left');
  const savedTop = localStorage.getItem('fpschallenge_hud_top');

  function clampAndSetPosition(left, top) {
    const pad = 12;
    const hudWidth = hud.offsetWidth || 230;
    const hudHeight = hud.offsetHeight || 220;
    const maxLeft = Math.max(pad, window.innerWidth - hudWidth - pad);
    const maxTop = Math.max(pad, window.innerHeight - hudHeight - pad);

    const safeLeft = Math.min(Math.max(pad, left), maxLeft);
    const safeTop = Math.min(Math.max(pad, top), maxTop);

    hud.style.left = `${safeLeft}px`;
    hud.style.top = `${safeTop}px`;
    hud.style.bottom = 'auto';
    hud.style.right = 'auto';

    localStorage.setItem('fpschallenge_hud_left', safeLeft);
    localStorage.setItem('fpschallenge_hud_top', safeTop);
  }

  function resetToDefault() {
    hud.style.left = 'auto';
    hud.style.top = 'auto';
    hud.style.right = '24px';
    hud.style.bottom = '24px';
    localStorage.removeItem('fpschallenge_hud_left');
    localStorage.removeItem('fpschallenge_hud_top');
  }

  if (savedLeft !== null && savedTop !== null) {
    clampAndSetPosition(parseInt(savedLeft, 10), parseInt(savedTop, 10));
  } else {
    resetToDefault();
  }

  // Header Bar
  const header = document.createElement('div');
  header.style.display = 'flex';
  header.style.alignItems = 'center';
  header.style.justifyContent = 'space-between';
  header.style.padding = '8px 12px';
  header.style.backgroundColor = 'rgba(255, 255, 255, 0.04)';
  header.style.borderBottom = '1px solid rgba(255, 255, 255, 0.08)';
  header.style.cursor = 'grab';

  const titleGroup = document.createElement('div');
  titleGroup.style.display = 'flex';
  titleGroup.style.alignItems = 'center';
  titleGroup.style.gap = '8px';

  const pulseDot = document.createElement('div');
  pulseDot.id = 'aq-pulse-dot';
  pulseDot.style.width = '9px';
  pulseDot.style.height = '9px';
  pulseDot.style.borderRadius = '50%';
  pulseDot.style.backgroundColor = isBotEnabled ? '#22c55e' : '#ef4444';
  pulseDot.style.boxShadow = isBotEnabled ? '0 0 10px #22c55e' : '0 0 10px #ef4444';

  const title = document.createElement('span');
  title.innerText = 'AUTO-QUEUE';
  title.style.fontSize = '11px';
  title.style.fontWeight = '800';
  title.style.letterSpacing = '1px';
  title.style.color = '#38bdf8';

  titleGroup.appendChild(pulseDot);
  titleGroup.appendChild(title);

  const minBtn = document.createElement('button');
  minBtn.id = 'aq-min-btn';
  minBtn.innerText = isMinimized ? '+' : '−';
  minBtn.style.display = 'flex';
  minBtn.style.alignItems = 'center';
  minBtn.style.justifyContent = 'center';
  minBtn.style.width = '24px';
  minBtn.style.height = '24px';
  minBtn.style.backgroundColor = 'rgba(255, 255, 255, 0.08)';
  minBtn.style.border = '1px solid rgba(255, 255, 255, 0.18)';
  minBtn.style.borderRadius = '6px';
  minBtn.style.color = '#f1f5f9';
  minBtn.style.cursor = 'pointer';
  minBtn.style.fontSize = '14px';
  minBtn.style.fontWeight = 'bold';
  minBtn.style.padding = '0';
  minBtn.style.lineHeight = '1';
  minBtn.style.transition = 'all 0.15s ease';

  minBtn.addEventListener('mouseenter', () => {
    minBtn.style.backgroundColor = 'rgba(56, 189, 248, 0.25)';
    minBtn.style.borderColor = '#38bdf8';
    minBtn.style.color = '#38bdf8';
  });

  minBtn.addEventListener('mouseleave', () => {
    minBtn.style.backgroundColor = 'rgba(255, 255, 255, 0.08)';
    minBtn.style.borderColor = 'rgba(255, 255, 255, 0.18)';
    minBtn.style.color = '#f1f5f9';
  });

  header.appendChild(titleGroup);
  header.appendChild(minBtn);

  let isDragging = false;
  let offsetX = 0, offsetY = 0;

  header.addEventListener('mousedown', (e) => {
    if (e.target === minBtn) return;
    isDragging = true;
    header.style.cursor = 'grabbing';
    const rect = hud.getBoundingClientRect();
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;
  });

  window.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    clampAndSetPosition(e.clientX - offsetX, e.clientY - offsetY);
  });

  window.addEventListener('mouseup', () => {
    if (isDragging) {
      isDragging = false;
      header.style.cursor = 'grab';
    }
  });

  header.addEventListener('dblclick', resetToDefault);

  window.addEventListener('resize', () => {
    clampAndSetPosition(hud.offsetLeft, hud.offsetTop);
  });

  // Body Container
  const body = document.createElement('div');
  body.id = 'aq-body';
  body.style.padding = '12px 14px';
  body.style.display = isMinimized ? 'none' : 'flex';
  body.style.flexDirection = 'column';
  body.style.gap = '10px';

  minBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    isMinimized = !isMinimized;
    localStorage.setItem('fpschallenge_panel_minimized', isMinimized);
    body.style.display = isMinimized ? 'none' : 'flex';
    minBtn.innerText = isMinimized ? '+' : '−';
  });

  // Main Toggle Button
  const toggleBtn = document.createElement('button');
  toggleBtn.id = 'aq-toggle-btn';
  toggleBtn.style.width = '100%';
  toggleBtn.style.padding = '10px 0';
  toggleBtn.style.fontSize = '12px';
  toggleBtn.style.fontWeight = '800';
  toggleBtn.style.letterSpacing = '0.5px';
  toggleBtn.style.border = 'none';
  toggleBtn.style.borderRadius = '8px';
  toggleBtn.style.cursor = 'pointer';
  toggleBtn.style.transition = 'all 0.2s ease';

  renderToggleState = function() {
    if (isBotEnabled) {
      toggleBtn.innerText = '⚡ ONLINE / READY';
      toggleBtn.style.background = 'linear-gradient(135deg, #15803d, #16a34a)';
      toggleBtn.style.color = '#ffffff';
      toggleBtn.style.boxShadow = '0 0 12px rgba(34, 197, 94, 0.4)';
      pulseDot.style.backgroundColor = '#22c55e';
      pulseDot.style.boxShadow = '0 0 10px #22c55e';
    } else {
      toggleBtn.innerText = '⏸️ OFFLINE / PAUSED';
      toggleBtn.style.background = 'linear-gradient(135deg, #991b1b, #dc2626)';
      toggleBtn.style.color = '#ffffff';
      toggleBtn.style.boxShadow = '0 0 12px rgba(220, 38, 38, 0.4)';
      pulseDot.style.backgroundColor = '#ef4444';
      pulseDot.style.boxShadow = '0 0 10px #ef4444';
    }
  };

  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    isBotEnabled = !isBotEnabled;
    localStorage.setItem('fpschallenge_autoqueue_enabled', isBotEnabled);
    renderToggleState();
    if (isBotEnabled) {
      updateHUDStatus('STANDBY', '#94a3b8');
    }
  });
  renderToggleState();

  // Auto Ready-Up Option
  const readyRow = document.createElement('div');
  readyRow.style.display = 'flex';
  readyRow.style.alignItems = 'center';
  readyRow.style.justifyContent = 'space-between';
  readyRow.style.padding = '7px 10px';
  readyRow.style.backgroundColor = 'rgba(255, 255, 255, 0.04)';
  readyRow.style.borderRadius = '6px';
  readyRow.style.border = '1px solid rgba(255, 255, 255, 0.08)';
  readyRow.style.cursor = 'pointer';

  const readyLabel = document.createElement('span');
  readyLabel.innerText = 'AUTO READY-UP';
  readyLabel.style.fontSize = '10px';
  readyLabel.style.fontWeight = '700';
  readyLabel.style.letterSpacing = '0.5px';
  readyLabel.style.color = '#cbd5e1';

  const readyBadge = document.createElement('span');
  readyBadge.style.fontSize = '10px';
  readyBadge.style.fontWeight = '800';
  readyBadge.style.padding = '2px 8px';
  readyBadge.style.borderRadius = '4px';

  function renderReadyState() {
    if (isAutoReadyEnabled) {
      readyBadge.innerText = 'ON';
      readyBadge.style.backgroundColor = 'rgba(34, 197, 94, 0.2)';
      readyBadge.style.color = '#4ade80';
      readyBadge.style.border = '1px solid rgba(34, 197, 94, 0.4)';
    } else {
      readyBadge.innerText = 'MANUAL';
      readyBadge.style.backgroundColor = 'rgba(148, 163, 184, 0.15)';
      readyBadge.style.color = '#94a3b8';
      readyBadge.style.border = '1px solid rgba(148, 163, 184, 0.3)';
    }
  }

  readyRow.addEventListener('click', (e) => {
    e.stopPropagation();
    isAutoReadyEnabled = !isAutoReadyEnabled;
    localStorage.setItem('fpschallenge_autoready_enabled', isAutoReadyEnabled);
    renderReadyState();
  });
  renderReadyState();

  readyRow.appendChild(readyLabel);
  readyRow.appendChild(readyBadge);

  // Speed Delay Section (Segmented Switch: 250ms | 350ms | 500ms)
  const delaySection = document.createElement('div');
  delaySection.style.display = 'flex';
  delaySection.style.flexDirection = 'column';
  delaySection.style.gap = '6px';

  const delayHeader = document.createElement('div');
  delayHeader.style.display = 'flex';
  delayHeader.style.justifyContent = 'space-between';
  delayHeader.style.alignItems = 'center';

  const delayTitle = document.createElement('span');
  delayTitle.innerText = 'CLICK SPEED';
  delayTitle.style.fontSize = '10px';
  delayTitle.style.fontWeight = '800';
  delayTitle.style.color = '#94a3b8';
  delayTitle.style.letterSpacing = '0.5px';

  const activeLabel = document.createElement('span');
  activeLabel.id = 'aq-active-speed-text';
  activeLabel.innerText = `${clickIntervalMs}ms`;
  activeLabel.style.fontSize = '11px';
  activeLabel.style.fontWeight = '800';
  activeLabel.style.color = '#38bdf8';
  activeLabel.style.fontFamily = 'monospace';

  delayHeader.appendChild(delayTitle);
  delayHeader.appendChild(activeLabel);

  // Segmented Capsule Container
  const segmentedBar = document.createElement('div');
  segmentedBar.style.display = 'grid';
  segmentedBar.style.gridTemplateColumns = 'repeat(3, 1fr)';
  segmentedBar.style.padding = '2px';
  segmentedBar.style.backgroundColor = 'rgba(0, 0, 0, 0.35)';
  segmentedBar.style.border = '1px solid rgba(255, 255, 255, 0.08)';
  segmentedBar.style.borderRadius = '8px';
  segmentedBar.style.gap = '2px';

  const speeds = [250, 350, 500];
  const segmentButtons = [];

  function updateActiveSpeed(ms) {
    clickIntervalMs = ms;
    localStorage.setItem('fpschallenge_queue_delay', ms);
    activeLabel.innerText = `${ms}ms`;

    segmentButtons.forEach(({ btn, val }) => {
      if (val === ms) {
        btn.style.backgroundColor = 'rgba(56, 189, 248, 0.22)';
        btn.style.color = '#ffffff';
        btn.style.fontWeight = '800';
        btn.style.boxShadow = '0 1px 4px rgba(0, 0, 0, 0.4), inset 0 0 0 1px rgba(56, 189, 248, 0.5)';
      } else {
        btn.style.backgroundColor = 'transparent';
        btn.style.color = '#94a3b8';
        btn.style.fontWeight = '600';
        btn.style.boxShadow = 'none';
      }
    });
  }

  speeds.forEach((ms) => {
    const seg = document.createElement('button');
    seg.innerText = `${ms}ms`;
    seg.style.padding = '6px 0';
    seg.style.fontSize = '11px';
    seg.style.border = 'none';
    seg.style.borderRadius = '6px';
    seg.style.cursor = 'pointer';
    seg.style.transition = 'all 0.15s ease';
    seg.style.fontFamily = 'inherit';
    seg.style.webkitFontSmoothing = 'antialiased';
    seg.style.textRendering = 'optimizeLegibility';
    seg.style.letterSpacing = '0.3px';

    seg.addEventListener('click', () => updateActiveSpeed(ms));

    segmentButtons.push({ btn: seg, val: ms });
    segmentedBar.appendChild(seg);
  });

  updateActiveSpeed(clickIntervalMs);

  delaySection.appendChild(delayHeader);
  delaySection.appendChild(segmentedBar);

  // Status Row
  const statusRow = document.createElement('div');
  statusRow.style.display = 'flex';
  statusRow.style.alignItems = 'center';
  statusRow.style.justifyContent = 'space-between';
  statusRow.style.paddingTop = '6px';
  statusRow.style.borderTop = '1px solid rgba(255, 255, 255, 0.06)';
  statusRow.style.fontSize = '10px';
  statusRow.style.color = '#64748b';

  const statusLabel = document.createElement('span');
  statusLabel.innerText = 'STATUS';
  statusLabel.style.fontWeight = '700';

  const statusVal = document.createElement('span');
  statusVal.id = 'aq-status-val';
  statusVal.innerText = isBotEnabled ? 'STANDBY' : 'PAUSED';
  statusVal.style.color = isBotEnabled ? '#94a3b8' : '#ef4444';
  statusVal.style.fontWeight = '800';

  statusRow.appendChild(statusLabel);
  statusRow.appendChild(statusVal);

  body.appendChild(toggleBtn);
  body.appendChild(readyRow);
  body.appendChild(delaySection);
  body.appendChild(statusRow);

  hud.appendChild(header);
  hud.appendChild(body);

  document.body.appendChild(hud);
}

function updateHUDStatus(text, color) {
  const el = document.getElementById('aq-status-val');
  if (el && el.innerText !== text) {
    el.innerText = text;
    el.style.color = color;
  }
}

// --- Automation Engine ---
function handleQueueAutomation() {
  const pageText = document.body ? document.body.innerText : '';

  // 1. Safety Check: In match
  if (pageText.includes('You have a game in progress') || pageText.includes('game in progress')) {
    if (isBotEnabled) {
      pauseBot('IN MATCH (PAUSED)');
    }
    return;
  }

  // 2. Safety Check: User manually left the queue
  if (pageText.includes('You have left the queue')) {
    if (isBotEnabled) {
      pauseBot('LEFT QUEUE (PAUSED)');
    }
    return;
  }

  if (!isBotEnabled || isScanning) {
    return;
  }

  isScanning = true;

  try {
    const clickableElements = document.querySelectorAll('button, div[role="button"], a');

    // 3. Match Page Action: Rejoin Queue
    for (let i = 0; i < clickableElements.length; i++) {
      const el = clickableElements[i];
      if (el.closest('#aq-hud')) continue;

      const txt = (el.textContent || '').trim().toUpperCase();
      if (txt.includes('REJOIN QUEUE')) {
        if (el.offsetParent !== null && !el.disabled) {
          updateHUDStatus('REJOINING QUEUE...', '#22c55e');
          el.click();
          isScanning = false;
          return;
        }
      }
    }

    // 4. Modal Action: Ready Up (Single-Click Lock)
    let foundReadyModal = false;
    for (let i = 0; i < clickableElements.length; i++) {
      const el = clickableElements[i];
      if (el.closest('#aq-hud')) continue;
      
      const txt = (el.textContent || '').trim().toUpperCase();
      if (txt.includes('READY UP')) {
        foundReadyModal = true;

        if (isAutoReadyEnabled) {
          if (!hasClickedReadyUp) {
            if (el.offsetParent !== null && !el.disabled) {
              updateHUDStatus('READIED UP', '#22c55e');
              el.click();
              hasClickedReadyUp = true;
              console.log('[AutoQueue] Clicked Ready Up once.');
            }
          } else {
            updateHUDStatus('WAITING ON PLAYERS', '#38bdf8');
          }
          isScanning = false;
          return;
        }
      }
    }

    if (!foundReadyModal) {
      hasClickedReadyUp = false;
    }

    // 5. Queue Status: Pause clicking if already inside queue
    const queueArea = document.querySelector('main, .queue-container, #root, #app') || document.body;
    if (queueArea.textContent.includes('Cancel Search')) {
      updateHUDStatus('IN QUEUE', '#38bdf8');
      isScanning = false;
      return;
    }

    // 6. Trigger Play Button
    const now = Date.now();
    if (now - lastClickTime < clickIntervalMs) {
      isScanning = false;
      return;
    }

    for (let i = 0; i < clickableElements.length; i++) {
      const el = clickableElements[i];
      if (el.closest('#aq-hud') || el.closest('header') || el.closest('nav')) continue;

      const txt = (el.textContent || '').trim().toUpperCase();
      if (txt === '+ PLAY' || txt === 'PLAY') {
        if (el.offsetParent !== null && !el.disabled) {
          updateHUDStatus('JOINING QUEUE...', '#eab308');
          el.click();
          lastClickTime = now;
          break;
        }
      }
    }
  } finally {
    isScanning = false;
  }
}

// --- Lifecycle Mount ---
function init() {
  createControlPanel();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

const observer = new MutationObserver((mutations) => {
  let shouldRun = false;
  for (let i = 0; i < mutations.length; i++) {
    if (mutations[i].target && mutations[i].target.closest && mutations[i].target.closest('#aq-hud')) {
      continue;
    }
    shouldRun = true;
    break;
  }

  if (shouldRun) {
    createControlPanel();
    handleQueueAutomation();
    handleServerLocationVoting();
  }
});

observer.observe(document.body, {
  childList: true,
  subtree: true
});

setInterval(handleQueueAutomation, 150);
