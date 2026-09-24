// --- State & Storage ---
let isBotEnabled = localStorage.getItem('fpschallenge_autoqueue_enabled') !== 'false';
let isAutoReadyEnabled = localStorage.getItem('fpschallenge_autoready_enabled') !== 'false';
let clickIntervalMs = parseInt(localStorage.getItem('fpschallenge_queue_delay') || '250', 10);
let isMinimized = localStorage.getItem('fpschallenge_panel_minimized') === 'true';
let lastClickTime = 0;
let isScanning = false;
let hasClickedReadyUp = false;

// Function to programmatically pause the bot and refresh UI
function pauseBot(reasonText) {
  isBotEnabled = false;
  localStorage.setItem('fpschallenge_autoqueue_enabled', 'false');
  if (typeof renderToggleState === 'function') {
    renderToggleState();
  }
  updateHUDStatus(reasonText || 'PAUSED', '#ef4444');
  console.log(`[AutoQueue] Auto-paused: ${reasonText}`);
}

// Global reference for updating toggle UI from anywhere
let renderToggleState = null;

// --- Floating HUD UI ---
function createControlPanel() {
  if (document.getElementById('aq-hud')) return;

  const hud = document.createElement('div');
  hud.id = 'aq-hud';
  hud.style.position = 'fixed';
  hud.style.bottom = '24px';
  hud.style.right = '24px';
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
  hud.style.overflow = 'hidden';

  // Drag Support
  let isDragging = false;
  let offsetX = 0, offsetY = 0;

  const header = document.createElement('div');
  header.style.display = 'flex';
  header.style.alignItems = 'center';
  header.style.justifyContent = 'space-between';
  header.style.padding = '10px 14px';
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
  minBtn.innerText = isMinimized ? '+' : '−';
  minBtn.style.background = 'none';
  minBtn.style.border = 'none';
  minBtn.style.color = '#94a3b8';
  minBtn.style.cursor = 'pointer';
  minBtn.style.fontSize = '15px';
  minBtn.style.fontWeight = 'bold';
  minBtn.style.padding = '0 4px';
  minBtn.style.lineHeight = '1';

  header.appendChild(titleGroup);
  header.appendChild(minBtn);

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
    hud.style.left = `${e.clientX - offsetX}px`;
    hud.style.top = `${e.clientY - offsetY}px`;
    hud.style.bottom = 'auto';
    hud.style.right = 'auto';
  });

  window.addEventListener('mouseup', () => {
    if (isDragging) {
      isDragging = false;
      header.style.cursor = 'grab';
    }
  });

  const body = document.createElement('div');
  body.id = 'aq-body';
  body.style.padding = '12px 14px';
  body.style.display = isMinimized ? 'none' : 'flex';
  body.style.flexDirection = 'column';
  body.style.gap = '10px';

  minBtn.addEventListener('click', () => {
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

  // Speed Delay Grid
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

  const btnGrid = document.createElement('div');
  btnGrid.style.display = 'grid';
  btnGrid.style.gridTemplateColumns = 'repeat(4, 1fr)';
  btnGrid.style.gap = '6px';

  const presets = [100, 250, 500, 1000];
  const pillButtons = [];

  function updateActiveSpeed(ms) {
    clickIntervalMs = ms;
    localStorage.setItem('fpschallenge_queue_delay', ms);
    activeLabel.innerText = `${ms}ms`;

    pillButtons.forEach(({ btn, val }) => {
      if (val === ms) {
        btn.style.backgroundColor = 'rgba(56, 189, 248, 0.2)';
        btn.style.borderColor = '#38bdf8';
        btn.style.color = '#ffffff';
        btn.style.boxShadow = '0 0 8px rgba(56, 189, 248, 0.4)';
      } else {
        btn.style.backgroundColor = 'rgba(255, 255, 255, 0.05)';
        btn.style.borderColor = 'rgba(255, 255, 255, 0.12)';
        btn.style.color = '#94a3b8';
        btn.style.boxShadow = 'none';
      }
    });
  }

  presets.forEach((ms) => {
    const pill = document.createElement('button');
    pill.innerText = `${ms}ms`;
    pill.style.padding = '8px 0';
    pill.style.fontSize = '11px';
    pill.style.fontWeight = '700';
    pill.style.borderRadius = '6px';
    pill.style.border = '1px solid';
    pill.style.cursor = 'pointer';

    pill.addEventListener('click', () => updateActiveSpeed(ms));

    pillButtons.push({ btn: pill, val: ms });
    btnGrid.appendChild(pill);
  });

  updateActiveSpeed(clickIntervalMs);

  delaySection.appendChild(delayHeader);
  delaySection.appendChild(btnGrid);

  // Status Bar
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

// --- High-Performance Automation Engine ---
function handleQueueAutomation() {
  // 1. SAFETY SCAN: Check if the site alerts that we have an active game
  const pageText = document.body ? document.body.innerText : '';
  if (pageText.includes('You have a game in progress') || pageText.includes('game in progress')) {
    if (isBotEnabled) {
      pauseBot('IN MATCH (PAUSED)');
    }
    return;
  }

  // If paused by user or auto-paused by the safety check above, abort
  if (!isBotEnabled) {
    return;
  }

  if (isScanning) return;
  isScanning = true;

  try {
    const clickableElements = document.querySelectorAll('button, div[role="button"], a');

    // 2. MATCH PAGE ACTION: Check for "REJOIN QUEUE" button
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

    // 3. MODAL ACTION: Check for "READY UP" modal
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

    // 4. QUEUE PAGE STATUS: Check if already waiting in queue
    const queueArea = document.querySelector('main, .queue-container, #root, #app') || document.body;
    if (queueArea.textContent.includes('Cancel Search')) {
      updateHUDStatus('IN QUEUE', '#38bdf8');
      isScanning = false;
      return;
    }

    // 5. QUEUE PAGE ACTION: Trigger Play Button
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

// --- Non-Blocking Lifecycle ---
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
  }
});

observer.observe(document.body, {
  childList: true,
  subtree: true
});

setInterval(handleQueueAutomation, 150);
