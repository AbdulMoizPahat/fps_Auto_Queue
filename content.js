// --- Config ---
const DEFAULTS = {
  enabled: true,     // bot on/off, persisted across refreshes
  joinTimeoutMin: 1, // stop if not in the queue after this many minutes (0 = off)
  autoReady: true,
  readyLate: false,  // true = click Ready Up with about 10s left
};
const STATE = { score: '#facc15' };
const CLICK_MS = 250;
const READY_WINDOW_S = 30, READY_LEFT_S = 10;
const REQUEUE_MS = 30000;
const CLICKABLE = 'button, div[role="button"], a';
const BAN_PHRASE = 'banned from playing in queues';

// Status: [line colour, label, run the loop fast]
const RED = '#ef4444', GREY = '#94a3b8', AMBER = '#eab308', BLUE = '#38bdf8', GREEN = '#22c55e', PURPLE = '#a78bfa';
const STATES = {
  'PAUSED': [GREY, 'OFF'],
  'STANDBY': [GREY, 'STANDBY', true],
  'JOINING QUEUE...': [AMBER, 'JOINING', true],
  'REQUEUEING': [BLUE, 'REQUEUEING', true],
  'IN QUEUE': [BLUE, 'IN QUEUE'],
  'READY UP (MANUAL)': [RED, 'READY UP!', true],
  'READY AT 10S': [AMBER, 'READY AT 10S', true],
  'READIED UP': [GREEN, 'READIED', true],
  'WAITING ON PLAYERS': [GREEN, 'WAITING'],
  'ACTIVE ELSEWHERE': [GREY, 'OTHER TAB'],
  'PLAY HUB': [GREY, 'PICK A QUEUE'],
  'MATCH FINISHED': [GREEN, 'FINISHED'],
  'BANNED (PAUSED)': [RED, 'BANNED'],
  'LEFT QUEUE (PAUSED)': [RED, 'LEFT QUEUE'],
  'JOIN TIMEOUT (PAUSED)': [RED, 'TIMED OUT'],
};
const stateOf = (text) => {
  const [color, label, fast] = STATES[text] || [PURPLE, text];
  return { color, label, fast };
};

// Match page phases, checked in order (first text match wins)
const MATCH_PHASES = [
  ['REJOIN QUEUE', 'MATCH FINISHED'],
  ['MAP VETO', 'MAP VETO'],
  ['MAP SELECT', 'MAP VETO'],
  ['PLAYER PICKER', 'PICKING PLAYERS'],
  ['LOCATION PICKER', 'SERVER VOTE']
];

// --- State ---
let settings = { ...DEFAULTS };
let isBotEnabled = DEFAULTS.enabled;
let isAutoReadyEnabled = DEFAULTS.autoReady;
let readyLeft = null, readySince = 0, lastClickTime = 0, hasClickedReadyUp = false;
let placedSeen = false, requeueUntil = 0, joinDeadline = null, leftQueueSeen = false, banCount = 0;
let currentStatus = { text: 'PAUSED' };
let hudApi = null;
let hudAbort = null;
let liveScore = null;    // { id, a, b } of the map being played
let scoreIssue = false;

// --- Storage: on/off is per browser, everything else syncs ---
const LOCAL_ONLY = ['enabled'];
function saveSettings(patch) {
  Object.assign(settings, patch);
  try {
    for (const [k, v] of Object.entries(patch)) chrome.storage[LOCAL_ONLY.includes(k) ? 'local' : 'sync'].set({ [k]: v });
  } catch (err) {
    console.warn('[AutoQueue] Could not save settings:', err.message);
  }
}

function loadSettings(callback) {
  const done = (local = {}, synced = {}) => {
    const stored = { ...local, ...synced, enabled: local.enabled };
    for (const k of Object.keys(DEFAULTS)) settings[k] = stored[k] ?? DEFAULTS[k];
    isAutoReadyEnabled = settings.autoReady;
    isBotEnabled = settings.enabled === true;
    currentStatus = { text: isBotEnabled ? 'STANDBY' : 'PAUSED' };
    callback();
  };
  try {
    chrome.storage.local.get(null, (local) => chrome.storage.sync.get(null, (synced) => done(local, synced)));
  } catch (err) {
    console.warn('[AutoQueue] Storage unavailable, using defaults:', err.message);
    done();
  }
}

// --- Helpers ---
function isVisible(el) {
  return el.getClientRects().length > 0;
}
function isUsable(el) {
  return isVisible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
}

// --- Tab owner: with several tabs open, only one clicks Play ---
const TAB_ID = Math.random().toString(36).slice(2);
const tabChannel = new BroadcastChannel('aq-owner');
let owner = { id: TAB_ID, t: 0 };  // t = when it claimed; newest claim wins, id breaks ties
let ownerSeen = Date.now();

function claimOwner() {
  owner = { id: TAB_ID, t: Date.now() };
  tabChannel.postMessage(owner);
}
tabChannel.onmessage = (e) => {
  const m = e.data;
  if (m.release) { if (m.id === owner.id) { owner = { id: '', t: 0 }; ownerSeen = 0; } return; } // the owner left its Play page
  if (m.t > owner.t || (m.t === owner.t && m.id >= owner.id)) owner = m;
  if (m.id === owner.id) ownerSeen = Date.now();
};
function isOwner() {
  if (owner.id === TAB_ID) return true;
  if (Date.now() - ownerSeen < 6000) return false;
  claimOwner(); // owner went silent (tab closed), take over
  return true;
}

function toggleBot() {
  if (isBotEnabled && currentStatus.text === 'ACTIVE ELSEWHERE') {
    claimOwner();
    updateHUDStatus('STANDBY');
    return;
  }
  isBotEnabled = !isBotEnabled;
  saveSettings({ enabled: isBotEnabled });
  if (isBotEnabled) claimOwner();
  else joinDeadline = null;
  updateHUDStatus(isBotEnabled ? 'STANDBY' : 'PAUSED');
}

function pauseBot(reason, persist) {
  isBotEnabled = false;
  joinDeadline = null;
  if (persist) saveSettings({ enabled: false });
  updateHUDStatus(reason);
  console.log(`[AutoQueue] Auto-paused: ${reason}`);
}

function updateHUDStatus(text) {
  if (currentStatus.text === text) return;
  currentStatus = { text };
  if (hudApi) hudApi.render();
}

// --- Edge Line HUD ---
// Click the label: start / stop. Right-click it: Ready mode and join timeout.
const HUD_CSS = `
.hud{font:600 12px/1.3 Inter,system-ui,-apple-system,sans-serif;letter-spacing:.06em;font-variant-numeric:tabular-nums}
.track{position:fixed;top:0;left:0;right:0;height:3px;z-index:2147483647;pointer-events:none;background:rgba(148,163,184,.16);overflow:hidden;transition:height .25s}
.fill{position:absolute;top:0;left:0;height:100%;border-radius:0 3px 3px 0;transition:width .3s linear,left .3s linear}
.fill.scan{width:30%!important;animation:scan 1.6s cubic-bezier(.45,0,.55,1) infinite}
.fill.wait{animation:wait 1.8s ease-in-out infinite}
@keyframes scan{from{left:-30%}to{left:100%}}
@keyframes wait{50%{opacity:.3}}
.label,.menu{position:fixed;left:50%;transform:translateX(-50%);z-index:2147483647;white-space:nowrap;
  background:rgba(13,17,23,.92);backdrop-filter:blur(10px);border:1px solid rgba(255,255,255,.1)}
.label{top:3px;display:flex;align-items:center;gap:8px;padding:5px 14px 6px;border-top:0;border-radius:0 0 12px 12px;cursor:pointer;
  font:inherit;letter-spacing:inherit;color:#f1f5f9;overflow:hidden;transition:top .25s,background-color .15s}
.label:hover{background:rgba(30,38,51,.95)}
.dot{width:7px;height:7px;border-radius:50%;background:var(--c);flex:none;transition:background-color .3s}
.meta{color:#94a3b8;font-weight:500}
.meta:empty{display:none}
.menu{top:40px;padding:10px;border-radius:14px;color:#94a3b8;display:grid;grid-template-columns:auto auto;gap:8px 12px;align-items:center;
  box-shadow:0 10px 30px rgba(0,0,0,.4);animation:drop .18s ease-out}
.menu[hidden]{display:none}
@keyframes drop{from{opacity:0;translate:0 -6px}}
.seg{display:flex;gap:2px;padding:2px;border-radius:9px;background:rgba(255,255,255,.06)}
.seg button{flex:1;font:inherit;color:#cbd5e1;background:none;border:0;border-radius:7px;padding:4px 10px;cursor:pointer;transition:background-color .15s,color .15s}
.seg button:hover{background:rgba(255,255,255,.08)}
.seg button[aria-pressed=true]{background:#e2e8f0;color:#0d1117}
button:focus-visible{outline:2px solid #38bdf8;outline-offset:-2px}
.big .track{height:8px}
.big .label{top:8px}
.big .menu{top:45px}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}.fill.scan{left:35%}}
`;

const SCORE_A = '#38bdf8', SCORE_B = '#fb923c';
const QUEUE_STATES = ['STANDBY', 'JOINING QUEUE...', 'REQUEUEING', 'IN QUEUE'];

function createControlPanel() {
  if (!document.body || document.getElementById('aq-host')) return;
  if (hudAbort) hudAbort.abort();
  hudAbort = new AbortController();
  const { signal } = hudAbort;

  const host = document.createElement('div');
  host.id = 'aq-host';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${HUD_CSS}</style><div class="hud"><div class="track"><div class="fill"></div></div>
    <button class="label" title="Click: start / stop (Alt+Q)&#10;Right-click: settings"><i class="dot"></i><span class="name"></span><span class="meta"></span></button>
    <div class="menu" hidden></div></div>`;
  const q = (sel) => root.querySelector(sel);
  const hud = q('.hud'), track = q('.track'), fill = q('.fill'), label = q('.label'), text = q('.name'), meta = q('.meta'), menu = q('.menu');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  let wasOn = isBotEnabled, lastName = '';

  const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const readyMode = () => (!isAutoReadyEnabled ? 'off' : settings.readyLate ? 'late' : 'now');

  const ROWS = [
    ['Ready', [['now', 'Instant'], ['late', 'At 10s'], ['off', 'Manual']], readyMode, (v) => {
      isAutoReadyEnabled = v !== 'off';
      saveSettings({ autoReady: isAutoReadyEnabled, readyLate: v === 'late' });
    }],
    ['Timeout', [[1, '1m'], [2, '2m'], [5, '5m'], [0, 'Off']], () => settings.joinTimeoutMin, (v) => {
      saveSettings({ joinTimeoutMin: v });
      joinDeadline = null;
    }],
  ];
  const buttons = [];
  for (const [title, options, current, set] of ROWS) {
    const name = document.createElement('span'), row = document.createElement('div');
    row.className = 'seg';
    name.textContent = title;
    for (const [value, caption] of options) {
      const b = document.createElement('button');
      b.textContent = caption;
      b.addEventListener('click', () => { set(value); render(); });
      buttons.push([b, current, value]);
      row.append(b);
    }
    menu.append(name, row);
  }

  function render() {
    const status = currentStatus.text;
    const { color, label: name } = stateOf(status);
    let left = 0, width = 1, secs = null;
    if (status === 'REQUEUEING') {
      const ms = Math.max(0, requeueUntil - Date.now());
      width = 1 - ms / REQUEUE_MS;
      secs = Math.ceil(ms / 1000);
    } else if (readyLeft !== null) {
      secs = Math.ceil(readyLeft);
      width = readyLeft / READY_WINDOW_S;
      if (!hasClickedReadyUp && readyLeft <= READY_LEFT_S) { // last 10s: close in from both ends
        width = Math.max(0, readyLeft / READY_LEFT_S);
        left = (1 - width) / 2;
      }
    } else if (joinDeadline !== null) {
      const ms = Math.max(0, joinDeadline - Date.now());
      width = ms / (settings.joinTimeoutMin * 60000);
      secs = Math.ceil(ms / 1000);
    }

    const matchId = (location.pathname.match(/^\/match\/(\d+)/) || [])[1];
    const score = readyLeft === null && liveScore && liveScore.id === matchId ? liveScore : null;
    const scan = !score && status === 'IN QUEUE';
    let paint = scan ? `linear-gradient(90deg,transparent,${color})` : color;
    if (score) {
      const cut = score.a + score.b ? (score.a / (score.a + score.b)) * 100 : 50;
      paint = `linear-gradient(90deg,${SCORE_A} ${cut}%,${SCORE_B} ${cut}%)`;
      left = 0;
      width = 1;
    }
    fill.style.background = paint;
    fill.style.left = `${left * 100}%`;
    fill.style.width = `${Math.max(0, Math.min(1, width)) * 100}%`;
    fill.classList.toggle('scan', scan);
    fill.classList.toggle('wait', !score && status === 'WAITING ON PLAYERS');
    hud.classList.toggle('big', status === 'READY UP (MANUAL)');

    const parts = [];
    if (secs !== null) parts.push(clock(Math.max(0, secs)));
    if (QUEUE_STATES.includes(status)) parts.push(isAutoReadyEnabled ? 'AUTO' : 'MANUAL');
    if (!isBotEnabled && status.endsWith('(PAUSED)')) parts.push('RESUME');
    if (matchId && scoreIssue) parts.push('SCORE RETRY');
    const info = parts.join(' · ');
    if (text.textContent !== name) text.textContent = name;
    if (meta.textContent !== info) meta.textContent = info;
    hud.style.setProperty('--c', color);
    buttons.forEach(([b, current, value]) => b.setAttribute('aria-pressed', String(current() === value)));

    if (!still.matches) {
      if (lastName && lastName !== name) text.animate([{ translate: '0 -100%' }, { translate: '0 0' }], { duration: 220, easing: 'ease-out' });
      if (wasOn !== isBotEnabled) { // start draws the line out from the centre, stop folds it back
        const frames = [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }];
        track.animate(isBotEnabled ? frames : frames.reverse(), { duration: 350, easing: 'ease-in-out' });
      }
    }
    lastName = name;
    wasOn = isBotEnabled;
  }

  label.addEventListener('click', toggleBot);
  label.addEventListener('contextmenu', (e) => { e.preventDefault(); menu.hidden = !menu.hidden; });
  window.addEventListener('pointerdown', (e) => { if (!e.composedPath().includes(host)) menu.hidden = true; }, { signal });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') menu.hidden = true; }, { signal });

  hudApi = { render };
  document.body.appendChild(host);
  render();
}

// --- Element Finders ---
function findReadyButton() {
  for (const el of document.querySelectorAll(CLICKABLE)) {
    if ((el.textContent || '').toUpperCase().includes('READY UP') && isVisible(el)) return el;
  }
  return null;
}

function findPlayButton() {
  for (const el of document.querySelectorAll(CLICKABLE)) {
    if (el.closest('header') || el.closest('nav')) continue;
    const txt = (el.textContent || '').trim().toUpperCase();
    if ((txt === '+ PLAY' || txt === 'PLAY') && isUsable(el)) return el;
  }
  return null;
}

// --- Match page helpers ---
function detectMatchPhase(text) {
  const up = text.toUpperCase();
  for (const [needle, label] of MATCH_PHASES) {
    if (up.includes(needle)) return label;
  }
  return 'IN MATCH';
}

// innerText forces layout, so cache what we read from it; the observer marks it stale on any page change
let domDirty = true;
let modalOpen = false; // Ready Up button or Game Found modal showing
let pageSnapAt = 0;
let pageSnap = { readyLeft: null, bans: 0, left: false, cancel: false, placed: false, found: false, cancelled: false, phase: 'IN MATCH' };
function pageSnapshot() {
  const now = Date.now();
  const gap = modalOpen ? 500 : 250; // the modal's own countdown keeps the page 'dirty': read it twice a second at most
  if ((domDirty && now - pageSnapAt > gap) || now - pageSnapAt > 700) {
    domDirty = false;
    pageSnapAt = now;
    const text = document.body ? document.body.innerText : '';
    const area = document.querySelector('main, .queue-container, #root, #app') || document.body;
    pageSnap = {
      readyLeft: (text.match(/Ready\s*(\d+)\s*s/i) || [])[1] | 0 || null,
      bans: text.toLowerCase().split(BAN_PHRASE).length - 1,
      left: text.includes('You have left the queue'),
      cancel: (area === document.body ? text : area.innerText).includes('Cancel Search'),
      found: /matchmaking\s*game found/i.test(text),            // the Game Found modal is open
      cancelled: /match cancelled|not all players readied up/i.test(text), // ...and it says the match was cancelled
      placed: /placed back in the queue/i.test(text),   // the toast: "Somebody didn't ready up in time ... You have been placed back in the queue."
      phase: detectMatchPhase(text)
    };
  }
  return pageSnap;
}

// --- Single Main Loop ---
function runTick() {
  const onMatch = window.location.pathname.includes('/match/');
  const readyBtn = findReadyButton();
  modalOpen = !!readyBtn;

  // Reset ready state whenever the modal is gone (runs regardless of bot state)
  if (!readyBtn) { hasClickedReadyUp = false; readySince = 0; }
  else if (!readySince) readySince = Date.now();

  // The join timeout only runs while the bot is actively trying to join from the queue page
  if (onMatch || readyBtn || !isBotEnabled) joinDeadline = null;

  if (readyBtn || onMatch) requeueUntil = 0;
  if (onMatch) readyLeft = null;

  // Match pages: only status, plus Ready Up when showing
  if (onMatch && !readyBtn) {
    if (isBotEnabled) {
      const phase = pageSnapshot().phase;
      updateHUDStatus(phase);
    }
    return;
  }

  const snap = pageSnapshot();
  modalOpen = !!readyBtn || (snap.found && !snap.cancelled);
  readyLeft = readyBtn || (snap.found && !snap.cancelled)
    ? snap.readyLeft ?? (readySince ? READY_WINDOW_S - (Date.now() - readySince) / 1000 : null)
    : null;

  const bans = snap.bans;
  if (bans > banCount && isBotEnabled) pauseBot('BANNED (PAUSED)', true);
  banCount = bans;

  const leftQueue = snap.left;
  if (leftQueue && !leftQueueSeen) {
    leftQueueSeen = true;
    if (isBotEnabled) pauseBot('LEFT QUEUE (PAUSED)');
  } else if (!leftQueue) {
    leftQueueSeen = false;
  }

  // That toast shows up when someone did not ready up: the site then shows a Play button for a few seconds, so hold off clicking
  if (snap.placed && !placedSeen && isBotEnabled) requeueUntil = Date.now() + REQUEUE_MS;
  placedSeen = snap.placed;

  if (!isBotEnabled) return;

  // Ready-Up modal: click it instantly, once
  if (readyBtn) {
    if (!isAutoReadyEnabled) {
      updateHUDStatus('READY UP (MANUAL)');
    } else if (!hasClickedReadyUp) {
      if (!isUsable(readyBtn)) return;
      if (settings.readyLate && readyLeft > READY_LEFT_S) {
        updateHUDStatus('READY AT 10S');
        return;
      }
      readyBtn.click();
      hasClickedReadyUp = true;
      updateHUDStatus('READIED UP');
      console.log('[AutoQueue] Clicked Ready Up once.');
    } else {
      updateHUDStatus('WAITING ON PLAYERS');
    }
    return;
  }

  // Game Found modal with no Ready Up button: you already readied and the others are still deciding (the site keeps "Cancel Search" behind it)
  if (snap.found && !snap.cancelled) {
    joinDeadline = null;
    updateHUDStatus('WAITING ON PLAYERS');
    return;
  }

  // Already searching
  if (snap.cancel) {
    joinDeadline = null;
    updateHUDStatus('IN QUEUE');
    requeueUntil = 0;
    return;
  }

  // Holding off after the toast (ends early the moment "Cancel Search" shows)
  if (Date.now() < requeueUntil) {
    joinDeadline = null;
    updateHUDStatus('REQUEUEING');
    return;
  }

  // The Play hub lists many queues: never auto-click Play there
  if (/^\/play(\/|$)/.test(window.location.pathname)) {
    joinDeadline = null;
    updateHUDStatus('PLAY HUB');
    return;
  }

  // Another tab owns Play clicking (only matters on a page that actually has a Play button)
  const playBtn = findPlayButton();
  if (playBtn && owner.id === TAB_ID && !owner.t) claimOwner(); // claim before the first click
  if (playBtn && !isOwner()) {
    joinDeadline = null;
    updateHUDStatus('ACTIVE ELSEWHERE');
    return;
  }

  // Join timeout
  const now = Date.now();
  if (joinDeadline !== null && now >= joinDeadline) {
    pauseBot('JOIN TIMEOUT (PAUSED)');
    return;
  }

  // Click Play (rate-limited)
  if (now - lastClickTime < CLICK_MS) return;

  if (playBtn) {
    if (joinDeadline === null && settings.joinTimeoutMin > 0) joinDeadline = now + settings.joinTimeoutMin * 60000;
    updateHUDStatus('JOINING QUEUE...');
    playBtn.click();
    lastClickTime = now;
  } else {
    updateHUDStatus('STANDBY');
  }
}

let lastIdleTick = 0;
let lastTickAt = 0;
function tick() {
  const nowT = Date.now();
  if (nowT - lastTickAt < 140) return; // the site's own countdown mutates the DOM constantly
  lastTickAt = nowT;
  if (!isBotEnabled) {
    const t = Date.now();
    if (t - lastIdleTick < 500) return;
    lastIdleTick = t;
  }
  runTick();
  if (hudApi) hudApi.render();
}

// --- Lifecycle Mount ---
let tickQueued = false;
function queueTick() {
  if (tickQueued) return;
  tickQueued = true;
  setTimeout(() => {
    tickQueued = false;
    tick();
  }, 150);
}

function start() {
  createControlPanel();
  window.addEventListener('keydown', (e) => {
    if (!e.repeat && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyQ') { e.preventDefault(); toggleBot(); }
  });

  // Tab owner: claim when this tab is focused on a page with a Play button; owner pings so others know it's alive
  const claimIfPlayable = () => { if (!document.hidden && findPlayButton()) claimOwner(); };
  window.addEventListener('focus', claimIfPlayable);
  document.addEventListener('visibilitychange', claimIfPlayable);
  // A tab only holds ownership while its page can still play (Play button, searching, or Ready Up showing); otherwise it lets go at once
  const canPlay = () => !!findPlayButton() || pageSnapshot().cancel || !!findReadyButton();
  setInterval(() => {
    if (owner.id !== TAB_ID || !owner.t) return;
    if (canPlay()) { tabChannel.postMessage(owner); return; }
    tabChannel.postMessage({ id: TAB_ID, t: owner.t, release: true });
    owner = { id: '', t: 0 };
    ownerSeen = 0;
  }, 2000);

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' && area !== 'sync') return;
      let changed = false;
      for (const [key, { newValue }] of Object.entries(changes)) {
        if (area === 'sync' && LOCAL_ONLY.includes(key)) continue;
        if (area === 'local' && !LOCAL_ONLY.includes(key)) continue;
        if (!(key in DEFAULTS) || newValue === undefined || settings[key] === newValue) continue;
        settings[key] = newValue;
        changed = true;
      }
      if (changed) {
        isAutoReadyEnabled = settings.autoReady;
        if (hudApi) hudApi.render();
      }
      // only a real on/off change counts, so other settings can't undo an auto-pause
      if (area !== 'local' || !changes.enabled) return;
      const on = changes.enabled.newValue === true;
      if (on === isBotEnabled) return;
      isBotEnabled = on;
      if (!on) joinDeadline = null;
      updateHUDStatus(on ? 'STANDBY' : 'PAUSED');
    });
  } catch (err) {
    console.warn('[AutoQueue] Live sync unavailable:', err.message);
  }

  new MutationObserver((mutations) => {
    for (const m of mutations) {
      const node = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (node && node.closest && node.closest('#aq-host')) continue;
      domDirty = true;
      createControlPanel();
      queueTick();
      return;
    }
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  // adaptive cadence: fast only while the bot is joining / readying; the DOM observer wakes it for anything else
  (function loop() {
    tick();
    setTimeout(loop, isBotEnabled ? (stateOf(currentStatus.text).fast ? 150 : 500) : 600);
  })();
}

function init() {
  loadSettings(start);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

// --- Live score sync (match pages) ---
// The site shows the score from a socket that can be blocked on some networks, so it never updates by itself.
// While a match page is open, poll the same API the page uses and write the live score into the header and the map card.
// Turn it off with the SCORE row in the HUD settings.
(function liveScoreSync() {
  const POLL_MS = 5000;
  const BACKOFF_MS = [15000, 30000]; // after failed polls: wait longer, back to 5s on the first success
  let fails = 0;
  let doneId = null;     // match whose final score the site already drew: nothing left to poll
  let busy = false;
  let lastSig = '';
  let lastId = null;
  let prevLive = null;   // the live map's score at the previous poll, to see which side just scored
  let warned = false;

  const matchId = () => (location.pathname.match(/^\/match\/(\d+)/) || [])[1] || null;
  const isNum = (n) => /^\d+$/.test(n.nodeValue.trim());

  function textNodes(root) {
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (!n.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const p = n.parentElement;
        if (p && p.closest('script,style,noscript,#aq-host')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    while (walker.nextNode()) out.push(walker.currentNode);
    return out;
  }

  // Smallest ancestor of `anchor` that holds at least `min` number-only text nodes
  function climb(anchor, min) {
    let el = anchor.parentElement;
    for (let i = 0; el && el !== document.body && i < 7; i++, el = el.parentElement) {
      if (textNodes(el).filter(isNum).length >= min) return el;
    }
    return null;
  }

  function setText(node, value) {
    const v = String(value), old = node.nodeValue.trim();
    if (old === v) return;
    node.nodeValue = v;
    if (/^[1-9]/.test(v) && !/^[1-9]/.test(old)) popNode(node);
  }

  // First point on the board ("-" or 0 turning into a number): the digit pops in from 1.4x
  function popNode(node) {
    const el = node.parentElement;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches || getComputedStyle(el).display === 'inline') return;
    el.animate([{ scale: '1.4', opacity: 0.3 }, { scale: '1', opacity: 1 }], { duration: 380, easing: 'ease-out' });
  }

  // A number that just changed glows gold for a moment
  function flashNode(node) {
    const el = node && node.parentElement;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    el.animate([{ color: STATE.score, textShadow: `0 0 12px ${STATE.score}` }, {}], { duration: 900, easing: 'ease-out' });
  }

  const isVs = (n) => n.nodeValue.trim().toLowerCase() === 'vs';
  const SCORE_PX = 24; // the big score digits are far larger than the small Elo numbers under the team names
  const fontPx = (n) => parseFloat(getComputedStyle(n.parentElement).fontSize) || 0;
  const bigNums = (nodes) => nodes.filter((n) => isNum(n) && fontPx(n) >= SCORE_PX);

  // The match header: the smallest block around "Start date" that holds the score, or the "vs" that stands in for it
  function findHeader() {
    const start = textNodes(document.body).find((n) => n.nodeValue.toLowerCase().includes('start date'));
    let el = start && start.parentElement;
    for (let i = 0; el && el !== document.body && i < 8; i++, el = el.parentElement) {
      const nodes = textNodes(el);
      if (nodes.some(isVs) || bigNums(nodes).length >= 2) return el;
    }
    return null;
  }

  // Until the first round is in, the site shows "vs" and its own score never arrives (its live feed can be blocked):
  // draw the score where the "vs" is, sized like the site's own score. It lives inside the "vs" block, so it goes when the site redraws.
  function drawScore(vs, first, second) {
    const host = vs.parentElement;
    vs.nodeValue = '';
    const box = document.createElement('span');
    box.className = 'aq-score';
    const px = Math.max(36, Math.round((parseFloat(getComputedStyle(host).fontSize) || 28) * 1.65));
    box.style.cssText = `display:inline-flex;align-items:center;gap:.3em;font-size:${px}px;font-weight:800;line-height:1;color:#fff;letter-spacing:0;text-transform:none;font-variant-numeric:tabular-nums`;
    const a = document.createElement('span'), c = document.createElement('span'), b = document.createElement('span');
    a.textContent = String(first);
    c.textContent = ':';
    c.style.cssText = 'opacity:.35;font-size:.6em';
    b.textContent = String(second);
    box.append(a, c, b);
    host.appendChild(box);
  }

  // The big header score: the two number nodes with a big font (the small ones are Elo gain/loss)
  function updateHeader(first, second, flashFirst, flashSecond, mapName) {
    const header = findHeader();
    if (!header) return null;
    let nodes = textNodes(header);
    let big = bigNums(nodes);
    if (big.length < 2) {
      const vs = nodes.find(isVs);
      if (!vs) return null;
      drawScore(vs, first, second);
      nodes = textNodes(header);
      big = bigNums(nodes);
      if (big.length < 2) return null;
    }
    setText(big[0], first);
    setText(big[1], second);
    if (flashFirst) flashNode(big[0]);
    if (flashSecond) flashNode(big[1]);
    // "LIVE" becomes "LIVE · MAPNAME", like the site draws it after a refresh
    const tag = mapName && nodes.find((n) => /^live(\s*\u00b7.*)?$/i.test(n.nodeValue.trim()));
    const want = tag && `LIVE \u00b7 ${String(mapName).toUpperCase()}`;
    if (tag && tag.nodeValue.trim() !== want) tag.nodeValue = want;
    return header;
  }

  // The score on a map card: found by its map name, skipping the header
  function updateMapCard(name, first, second, header, moved) {
    const label = name.toLowerCase();
    const anchors = textNodes(document.body).filter((n) =>
      n.nodeValue.trim().toLowerCase() === label && !(header && header.contains(n)));
    for (const a of anchors) {
      const card = climb(a, 2);
      if (!card || (header && card.contains(header))) continue;
      const nums = textNodes(card).filter(isNum);
      if (nums.length < 2) continue;
      const changed = nums[0].nodeValue.trim() !== String(first) || nums[1].nodeValue.trim() !== String(second);
      setText(nums[0], first);
      setText(nums[1], second);
      if (changed && moved && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) card.animate([{ translate: '0 0' }, { translate: '0 -3px', offset: 0.4 }, { translate: '0 0' }], { duration: 450, easing: 'ease-out' });
      return;
    }
  }

  let busyAt = 0;       // when the running poll started (a poll can never hold the loop for long)
  let noHeader = 0;     // polls in a row that had scores but found no header on the page to write them into
  let warnedHeader = false;

  async function sync() {
    const id = matchId();
    if (busy && Date.now() - busyAt > 12000) busy = false; // watchdog
    if (busy || document.hidden || !id || id === doneId) return;
    if (id !== lastId) { lastId = id; lastSig = ''; prevLive = null; noHeader = 0; warnedHeader = false; scoreIssue = false; } // new match: the first read is not a score change
    busy = true;
    busyAt = Date.now();
    const ctl = new AbortController();
    const killer = setTimeout(() => ctl.abort(), 8000); // a stalled request used to freeze the sync until a page refresh
    try {
      const res = await fetch(`/api/v1/match-detail/${id}/overview`, {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: ctl.signal,
        headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = (await res.json()).match;
      fails = 0;
      scoreIssue = noHeader >= 8;
      if (!data) return;

      const maps = data.maps || [];
      const scored = maps.filter((m) => m.firstScore != null && m.secondScore != null);
      const open = scored.find((m) => !m.isFinished);

      // The match's own score is already a number (0) before it starts, so it only means "finished" once no scored map is still being played.
      // The site draws final scores itself: nothing left to poll.
      const cs = data.scores && data.scores.challengerTeam && data.scores.challengerTeam.score;
      if (/^\d+$/.test(String(cs)) && !open && (scored.length || (maps.length && maps.every((m) => m.isFinished)))) {
        doneId = id;
       
        return;
      }
      if (!scored.length) { return; } // not started yet: nothing to show

      const live = open || scored[scored.length - 1];
      const sig = scored.map((m) => `${m.id}:${m.firstScore}-${m.secondScore}`).join('|');
      const moved = lastSig !== '' && sig !== lastSig;
      const header = updateHeader(
        live.firstScore, live.secondScore,
        moved && prevLive && prevLive.a !== live.firstScore,
        moved && prevLive && prevLive.b !== live.secondScore,
        live.map && live.map.name
      );
      for (const m of scored) updateMapCard(m.map.name, m.firstScore, m.secondScore, header, moved);
      prevLive = { a: live.firstScore, b: live.secondScore };

      // The page may still be drawing right after the redirect: look again soon
      noHeader = header ? 0 : noHeader + 1;
      scoreIssue = noHeader >= 8;
      liveScore = { id, a: Number(live.firstScore), b: Number(live.secondScore) };
      if (hudApi) hudApi.render();
      if (noHeader >= 8 && !warnedHeader) { warnedHeader = true; console.warn('[AutoQueue] Score sync: the score header was not found on this page'); }

      if (sig !== lastSig) {
        lastSig = sig;
        console.log(`[AutoQueue] Score updated: ${live.firstScore} : ${live.secondScore}`);
      }
    } catch (err) {
      fails++;
      if (fails >= 3) { scoreIssue = true; if (hudApi) hudApi.render(); }
      if (!warned) { warned = true; console.warn('[AutoQueue] Score sync problem:', err.message); }
    } finally {
      clearTimeout(killer);
      busy = false;
    }
  }

  (function loop() {
    sync().finally(() => setTimeout(loop, fails ? BACKOFF_MS[Math.min(fails, BACKOFF_MS.length) - 1] : noHeader && noHeader < 8 ? 1500 : POLL_MS));
  })();
  // The site changes pages without reloading: pick a new match up within a second instead of waiting for the next poll
  setInterval(() => { const id = matchId(); if (id && id !== lastId) sync(); }, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
})();