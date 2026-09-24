// --- State & Storage ---
let isBotEnabled = localStorage.getItem('fpschallenge_autoqueue_enabled') !== 'false';
let clickIntervalMs = parseInt(localStorage.getItem('fpschallenge_queue_delay') || '250', 10);
let isMinimized = localStorage.getItem('fpschallenge_panel_minimized') === 'true';
let lastClickTime = 0;
let isScanning = false;

// --- Floating HUD UI ---
function createControlPanel() {
  if (document.getElementById('aq-hud')) return;

  const hud = document.createElement('div');
  hud.id = 'aq-hud';
  hud.style.position = 'fixed';
  hud.style.bottom = '24px';
  hud.style.right = '24px';
  hud.style.zIndex = '9999999';
  hud.style.width = '240px';
  hud.style.backgroundColor = 'rgba(13, 17, 23, 0.94)';
  hud.style.backdropFilter = 'blur(12px)';
  hud.style.border = '1px solid rgba(56, 189, 248, 0.25)';
  hud.style.borderRadius = '12px';
  hud.style.boxShadow = '0 10px 30px rgba(0, 0, 0, 0.75), 0 0 15px rgba(56, 189, 248, 0.1)';
  hud.style.fontFamily = 'Inter, -apple-system, system-ui, sans-serif';
  hud.style.color = '#e2e8f0';
  hud.style.userSelect = 'none';
  hud.style.overflow = 'hidden';

  // Drag logic
  let isDragging = false;
  let offsetX = 0, offsetY = 0;

  const header = document.createElement('div');
  header.style.display = 'flex';
  header.style.alignItems = 'center';
  header.style.justifyContent = 'space-between';
  header.style.padding = '10px 14px';
  header.style.backgroundColor = 'rgba(255, 255, 255, 0.03)';
  header.style.borderBottom = '1px solid rgba(255, 255, 255, 0.08)';
  header.style.cursor = 'grab';

  const titleGroup = document.createElement('div');
  titleGroup.style.display = 'flex';
  titleGroup.style.alignItems = 'center';
  titleGroup.style.gap = '8px';

  const pulseDot = document.createElement('div');
  pulseDot.id = 'aq-pulse-dot';
  pulseDot.style.width = '8px';
  pulseDot.style.height = '8px';
  pulseDot.style.borderRadius = '50%';
  pulseDot.style.backgroundColor = isBotEnabled ? '#22c55e' : '#ef4444';
  pulseDot.style.boxShadow = isBotEnabled ? '0 0 8px #22c55e' : '0 0 8px #ef4444';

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
  minBtn.style.fontSize = '14px';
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
  body.style.gap = '12px';

  minBtn.addEventListener('click', () => {
    isMinimized = !isMinimized;
    localStorage.setItem('fpschallenge_panel_minimized', isMinimized);
    body.style.display = isMinimized ? 'none' : 'flex';
    minBtn.innerText = isMinimized ? '+' : '−';
  });

  const toggleBtn = document.createElement('button');
  toggleBtn.id = 'aq-toggle-btn';
  toggleBtn.style.width = '100%';
  toggleBtn.style.padding = '9px 0';
  toggleBtn.style.fontSize = '11px';
  toggleBtn.style.fontWeight = '700';
  toggleBtn.style.letterSpacing = '0.5px';
  toggleBtn.style.border = 'none';
  toggleBtn.style.borderRadius = '8px';
  toggleBtn.style.cursor = 'pointer';

  function renderToggleState() {
    if (isBotEnabled) {
      toggleBtn.innerText = 'ONLINE / READY';
      toggleBtn.style.background = 'linear-gradient(135deg, #15803d, #16a34a)';
      toggleBtn.style.color = '#ffffff';
      toggleBtn.style.boxShadow = '0 0 12px rgba(34, 197, 94, 0.35)';
      pulseDot.style.backgroundColor = '#22c55e';
      pulseDot.style.boxShadow = '0 0 8px #22c55e';
    } else {
      toggleBtn.innerText = 'OFFLINE / PAUSED';
      toggleBtn.style.background = 'linear-gradient(135deg, #991b1b, #dc2626)';
      toggleBtn.style.color = '#ffffff';
      toggleBtn.style.boxShadow = '0 0 12px rgba(220, 38, 38, 0.35)';
      pulseDot.style.backgroundColor = '#ef4444';
      pulseDot.style.boxShadow = '0 0 8px #ef4444';
    }
  }

  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    isBotEnabled = !isBotEnabled;
    localStorage.setItem('fpschallenge_autoqueue_enabled', isBotEnabled);
    renderToggleState();
  });
  renderToggleState();

  const delaySection = document.createElement('div');
  delaySection.style.display = 'flex';
  delaySection.style.flexDirection = 'column';
  delaySection.style.gap = '6px';

  const labelRow = document.createElement('div');
  labelRow.style.display = 'flex';
  labelRow.style.justifyContent = 'space-between';
  labelRow.style.alignItems = 'center';

  const delayLabel = document.createElement('span');
  delayLabel.innerText = 'CLICK SPEED';
  delayLabel.style.fontSize = '10px';
  delayLabel.style.fontWeight = '700';
  delayLabel.style.color = '#64748b';

  const numberInput = document.createElement('input');
  numberInput.type = 'number';
  numberInput.min = '50';
  numberInput.max = '3000';
  numberInput.step = '25';
  numberInput.value = clickIntervalMs;
  numberInput.style.width = '55px';
  numberInput.style.padding = '2px 4px';
  numberInput.style.fontSize = '11px';
  numberInput.style.fontFamily = 'monospace';
  numberInput.style.textAlign = 'right';
  numberInput.style.backgroundColor = 'rgba(0, 0, 0, 0.4)';
  numberInput.style.border = '1px solid rgba(255, 255, 255, 0.1)';
  numberInput.style.borderRadius = '4px';
  numberInput.style.color = '#38bdf8';
  numberInput.style.outline = 'none';

  labelRow.appendChild(delayLabel);
  labelRow.appendChild(numberInput);

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '50';
  slider.max = '1500';
  slider.step = '25';
  slider.value = clickIntervalMs;
  slider.style.width = '100%';
  slider.style.accentColor = '#38bdf8';
  slider.style.cursor = 'pointer';

  function updateDelay(val) {
    clickIntervalMs = Math.max(50, parseInt(val, 10) || 250);
    slider.value = clickIntervalMs;
    numberInput.value = clickIntervalMs;
    localStorage.setItem('fpschallenge_queue_delay', clickIntervalMs);
  }

  slider.addEventListener('input', (e) => updateDelay(e.target.value));
  numberInput.addEventListener('change', (e) => updateDelay(e.target.value));

  const presetRow = document.createElement('div');
  presetRow.style.display = 'grid';
  presetRow.style.gridTemplateColumns = 'repeat(4, 1fr)';
  presetRow.style.gap = '4px';

  const presets = [100, 250, 500, 1000];
  presets.forEach((ms) => {
    const pill = document.createElement('button');
    pill.innerText = `${ms}ms`;
    pill.style.padding = '4px 0';
    pill.style.fontSize = '9px';
    pill.style.fontWeight = '600';
    pill.style.color = '#94a3b8';
    pill.style.backgroundColor = 'rgba(255, 255, 255, 0.05)';
    pill.style.border = '1px solid rgba(255, 255, 255, 0.08)';
    pill.style.borderRadius = '4px';
    pill.style.cursor = 'pointer';
    pill.addEventListener('click', () => updateDelay(ms));
    presetRow.appendChild(pill);
  });

  const statusRow = document.createElement('div');
  statusRow.style.display = 'flex';
  statusRow.style.alignItems = 'center';
  statusRow.style.justifyContent = 'space-between';
  statusRow.style.paddingTop = '4px';
  statusRow.style.borderTop = '1px solid rgba(255, 255, 255, 0.05)';
  statusRow.style.fontSize = '9px';
  statusRow.style.color = '#64748b';

  const statusLabel = document.createElement('span');
  statusLabel.innerText = 'STATUS';

  const statusVal = document.createElement('span');
  statusVal.id = 'aq-status-val';
  statusVal.innerText = 'STANDBY';
  statusVal.style.color = '#94a3b8';
  statusVal.style.fontWeight = 'bold';

  statusRow.appendChild(statusLabel);
  statusRow.appendChild(statusVal);

  delaySection.appendChild(labelRow);
  delaySection.appendChild(slider);
  delaySection.appendChild(presetRow);

  body.appendChild(toggleBtn);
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
  if (isScanning || !isBotEnabled) {
    if (!isBotEnabled) updateHUDStatus('PAUSED', '#ef4444');
    return;
  }

  isScanning = true;

  try {
    const clickableElements = document.querySelectorAll('button, div[role="button"], a');

    // 1. MATCH PAGE ACTION: Check for "REJOIN QUEUE" button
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

    // 2. MODAL ACTION: Check for "READY UP" modal
    for (let i = 0; i < clickableElements.length; i++) {
      const el = clickableElements[i];
      if (el.closest('#aq-hud')) continue;
      
      const txt = el.textContent || '';
      if (txt.includes('READY UP')) {
        if (el.offsetParent !== null && !el.disabled) {
          updateHUDStatus('ACCEPTING MATCH...', '#22c55e');
          el.click();
          isScanning = false;
          return;
        }
      }
    }

    // 3. QUEUE PAGE STATUS: Check if already waiting in queue
    const queueArea = document.querySelector('main, .queue-container, #root, #app') || document.body;
    if (queueArea.textContent.includes('Cancel Search')) {
      updateHUDStatus('IN QUEUE', '#38bdf8');
      isScanning = false;
      return;
    }

    // 4. QUEUE PAGE ACTION: Trigger Play Button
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

// --- Initialization ---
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
