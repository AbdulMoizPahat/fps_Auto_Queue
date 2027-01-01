// --- Config ---
const DEFAULTS = {
  enabled: true,     // bot on/off, persisted across refreshes
  autoReady: true,
  readyLate: false,  // true = click Ready Up with about 10s left
};
const STATE = { score: '#facc15' };
const READY_WINDOW_S = 30, READY_LEFT_S = 10;
const FAST_SCORE = 12; // from this score, check every second
const CLICKABLE = 'button, div[role="button"], a';
const BAN_PHRASE = 'banned from playing in queues';

// Status: [line colour, label, run the loop fast]
const RED = '#ef4444', GREY = '#94a3b8', AMBER = '#eab308', BLUE = '#38bdf8', GREEN = '#22c55e', PURPLE = '#a78bfa';
const STATES = {
  'PAUSED': [GREY, 'OFF'],
  'STANDBY': [GREY, 'STANDBY'],
  'IN QUEUE': [BLUE, 'IN QUEUE'],
  'READY UP (MANUAL)': [RED, 'READY UP!', true],
  'READY AT 10S': [AMBER, 'READY AT 10S', true],
  'READIED UP': [GREEN, 'READIED', true],
  'WAITING ON PLAYERS': [GREEN, 'WAITING'],
  'MATCH FINISHED': [GREEN, 'FINISHED'],
  'BANNED (PAUSED)': [RED, 'BANNED'],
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
let readyLeft = null, readySince = 0, hasClickedReadyUp = false;
let banCount = 0;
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

function toggleBot() {
  isBotEnabled = !isBotEnabled;
  saveSettings({ enabled: isBotEnabled });
  updateHUDStatus(isBotEnabled ? 'STANDBY' : 'PAUSED');
}

function pauseBot(reason, persist) {
  isBotEnabled = false;
  if (persist) saveSettings({ enabled: false });
  updateHUDStatus(reason);
  console.log(`[AutoQueue] Auto-paused: ${reason}`);
}

function updateHUDStatus(text) {
  if (currentStatus.text === text) return;
  currentStatus = { text };
  if (hudApi) hudApi.render();
}

// --- Mini pill HUD ---
// Click: on / off (or Ready Up when it asks). Right-click: settings.
const HUD_CSS = `
.hud{--bg:#0d1117;--fg:#f1f5f9;--dim:#94a3b8;--soft:rgba(148,163,184,.22);--spring:cubic-bezier(.3,1.6,.5,1);
  font:600 11px/14px Inter,system-ui,-apple-system,sans-serif}
@media (prefers-color-scheme:light){.hud{--bg:#fff;--fg:#0f172a;--dim:#64748b}}
.label,.menu{position:fixed;right:140px;z-index:2147483647;white-space:nowrap;background:#12161b;color:#8b939d;border:1px solid #232a32}
.label{top:8px;height:40px;min-width:40px;padding:0 10px;border-radius:8px;font:600 14px/18px Inter,system-ui,sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;overflow:hidden;
  transition:transform .15s var(--spring),background-color .25s,color .25s,border-color .25s}
.label:hover{border-color:#3a434d}
.label:active{transform:scale(.92)}
.label svg{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;transition:rotate .5s var(--spring)}
.on .label{background:#27a6c0;border-color:#27a6c0;color:#0d1014}
.on .label svg{rotate:360deg}
.name{margin-left:8px}
.name:empty{display:none}
.alert .label{background:#ef4444;border-color:#ef4444;color:#0d1014;animation:beat .9s ease-in-out infinite}
@keyframes beat{50%{box-shadow:0 0 0 6px rgba(239,68,68,.35)}}
.menu{top:54px;font-size:12px;line-height:16px;padding:10px;border-radius:14px;color:var(--dim);display:flex;gap:12px;align-items:center;
  box-shadow:0 10px 30px rgba(0,0,0,.35);animation:drop .25s var(--spring)}
.menu[hidden]{display:none}
@keyframes drop{from{opacity:0;translate:0 -8px;scale:.94}}
.seg{display:flex;gap:2px;padding:2px;border-radius:9px;background:var(--soft)}
.seg button{font:inherit;color:var(--fg);background:none;border:0;border-radius:7px;padding:4px 10px;cursor:pointer;transition:background-color .2s,color .2s}
.seg button[aria-pressed=true]{background:var(--fg);color:var(--bg)}
button:focus-visible{outline:2px solid #38bdf8;outline-offset:-2px}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;

const ALERTS = { 'READY UP (MANUAL)': 'READY UP!', 'BANNED (PAUSED)': 'BANNED' };

function createControlPanel() {
  if (!document.body || document.getElementById('aq-host')) return;
  if (hudAbort) hudAbort.abort();
  hudAbort = new AbortController();
  const { signal } = hudAbort;

  const host = document.createElement('div');
  host.id = 'aq-host';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${HUD_CSS}</style><div class="hud">
    <button class="label"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 6a7.75 7.75 0 1 0 10 0M12 4v8"/></svg><span class="name"></span></button>
    <div class="menu" hidden>Ready<span class="seg"></span></div></div>`;
  const q = (sel) => root.querySelector(sel);
  const hud = q('.hud'), label = q('.label'), menu = q('.menu'), seg = q('.seg'), text = q('.name');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const motion = (el, frames, options) => { if (!still.matches) el.animate(frames, options); };
  const readyMode = () => (!isAutoReadyEnabled ? 'off' : settings.readyLate ? 'late' : 'now');

  const buttons = [['now', 'Instant'], ['late', 'At 10s'], ['off', 'Manual']].map(([value, caption]) => {
    const b = document.createElement('button');
    b.textContent = caption;
    b.addEventListener('click', () => {
      isAutoReadyEnabled = value !== 'off';
      saveSettings({ autoReady: isAutoReadyEnabled, readyLate: value === 'late' });
      render();
    });
    seg.append(b);
    return [b, value];
  });

  function render() {
    const alert = ALERTS[currentStatus.text];
    const mode = readyMode();
    const name = alert || (!isBotEnabled || mode === 'off' ? '' : mode === 'late' ? 'At 10s' : 'Auto');
    const oldWidth = label.offsetWidth, changed = text.textContent !== name;
    text.textContent = name;
    hud.classList.toggle('on', isBotEnabled);
    hud.classList.toggle('alert', !!alert);
    label.setAttribute('aria-pressed', String(isBotEnabled));
    label.setAttribute('aria-label', `Auto-queue ${isBotEnabled ? 'on' : 'off'}`);
    for (const [b, value] of buttons) b.setAttribute('aria-pressed', String(mode === value));
    label.title = currentStatus.text === 'READY UP (MANUAL)' ? 'Click to ready up' : 'Click: on / off (Alt+Q)\nRight-click: settings';
    if (!changed) return;
    motion(text, [{ translate: '0 -120%', opacity: 0 }, { translate: '0 0', opacity: 1 }], { duration: 260, easing: 'ease-out' });
    if (oldWidth) motion(label, [{ width: `${oldWidth}px` }, { width: `${label.offsetWidth}px` }], { duration: 320, easing: 'cubic-bezier(.3,1.5,.5,1)' });
  }

  // green ripple: the bot just clicked something for you
  const pulse = () => motion(label, [{ boxShadow: '0 0 0 0 #22c55e' }, { boxShadow: '0 0 0 12px transparent' }], { duration: 700, iterations: 2, easing: 'ease-out' });

  const toggleMenu = () => { menu.hidden = !menu.hidden; };
  label.addEventListener('click', () => {
    if (currentStatus.text === 'READY UP (MANUAL)') { // ready up from the pill, never stop the bot here
      const b = findReadyButton();
      if (b && isUsable(b)) b.click();
      return;
    }
    toggleBot();
    render();
  });
  label.addEventListener('contextmenu', (e) => { e.preventDefault(); toggleMenu(); });
  window.addEventListener('pointerdown', (e) => { if (!e.composedPath().includes(host)) menu.hidden = true; }, { signal });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') menu.hidden = true; }, { signal });

  hudApi = { render, pulse };
  document.body.appendChild(host);
  render();
  motion(label, [{ translate: '0 -150%' }, { translate: '0 0' }], { duration: 500, easing: 'cubic-bezier(.3,1.6,.5,1)' });
}

// --- Element Finders ---
function findReadyButton() {
  for (const el of document.querySelectorAll(CLICKABLE)) {
    if ((el.textContent || '').toUpperCase().includes('READY UP') && isVisible(el)) return el;
  }
  return null;
}

// --- Rejoin Queue: only for a match of yours that this tab saw running ---
const matchId = () => (location.pathname.match(/^\/match\/(\d+)/) || [])[1] || null;
const squash = (t) => (t || '').replace(/\s+/g, '').toLowerCase();
const LIVE_TEXT = /match in progress|player picker|is picking|map veto|map select|location picker/i;

function findByText(wanted) {
  for (const el of document.querySelectorAll(CLICKABLE)) {
    if (squash(el.textContent) === wanted && isUsable(el)) return el;
  }
  return null;
}

// Your name comes from the avatar link at the bottom of the sidebar; the last one seen is kept.
// Your match = a live match page (not an old result) that has your profile link in its player lists.
function isMyMatch(id) {
  if (!document.title.includes('#' + id)) return false; // the page is still drawing another match
  const links = [...document.querySelectorAll('a[href*="/user/"]')].filter(isVisible)
    .map((a) => ({ a, name: a.pathname.toLowerCase(), box: a.getBoundingClientRect() }));
  const mine = links.find((l) => l.box.left < 80 && l.box.top > innerHeight / 2);
  if (mine && localStorage.getItem('aq-me') !== mine.name) localStorage.setItem('aq-me', mine.name);
  const me = localStorage.getItem('aq-me');
  const listed = links.some((l) => l.name === me && l.box.left >= 80 && !l.a.closest('[class*="chat" i]')
    && squash(l.a.textContent).includes(me.split('/').pop()));
  return listed && LIVE_TEXT.test(document.body.innerText);
}

// sessionStorage: this tab, survives the backup refresh. localStorage: all tabs, so one match is rejoined once.
const isArmed = (id) => !!id && sessionStorage.getItem('aq-live') === id && localStorage.getItem('aq-done') !== id;

function tryRejoin() {
  const id = matchId();
  if (!id) { sessionStorage.removeItem('aq-live'); return; }
  const button = findByText('rejoinqueue');
  if (!button) {
    if (sessionStorage.getItem('aq-live') !== id && localStorage.getItem('aq-done') !== id && isMyMatch(id)) {
      sessionStorage.setItem('aq-live', id);
      console.log(`[AutoQueue] Match ${id} is yours, will rejoin when it ends.`);
    }
    return;
  }
  if (!isArmed(id)) return;
  localStorage.setItem('aq-done', id); // also when the bot is off, so switching it on later clicks nothing
  if (!isBotEnabled) return;
  button.click();
  hudApi?.pulse();
  console.log('[AutoQueue] Clicked Rejoin Queue once.');
}

// --- Ready Up ---
// Read fresh every time: the site's countdown, else the time since the popup appeared
function countdown(button) {
  const text = document.body.innerText.match(/Ready\s*(\d+)\s*s/i);
  if (text) return Number(text[1]);
  for (let el = button.parentElement, i = 0; el && el !== document.body && i < 6; i++, el = el.parentElement) {
    const m = el.innerText.match(/\b0:(\d\d)\b/) || el.innerText.match(/\b(\d{1,2})\s*s\b/);
    if (m) return Number(m[1]);
  }
  return readySince ? READY_WINDOW_S - (Date.now() - readySince) / 1000 : null;
}

function tryReady() {
  const button = findReadyButton();
  if (!button) { hasClickedReadyUp = false; readySince = 0; return; }
  if (!readySince) readySince = Date.now();
  if (!isBotEnabled || !isAutoReadyEnabled || hasClickedReadyUp || !isUsable(button)) return;
  if (settings.readyLate && countdown(button) > READY_LEFT_S) return;
  hasClickedReadyUp = true;
  button.click();
  hudApi?.pulse();
  console.log('[AutoQueue] Clicked Ready Up once.');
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
let pageSnap = { readyLeft: null, bans: 0, cancel: false, found: false, cancelled: false, phase: 'IN MATCH' };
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
      cancel: (area === document.body ? text : area.innerText).search(/searching for a match/i) !== -1,
      found: /matchmaking\s*game found/i.test(text),            // the Game Found modal is open
      cancelled: /match cancelled|not all players readied up/i.test(text), // ...and it says the match was cancelled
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

  tryReady();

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
  readyLeft = readyBtn ? countdown(readyBtn)
    : snap.found && !snap.cancelled ? snap.readyLeft : null;

  const bans = snap.bans;
  if (bans > banCount && isBotEnabled) pauseBot('BANNED (PAUSED)', true);
  banCount = bans;

  if (!isBotEnabled) return;

  if (readyBtn) {
    if (!isAutoReadyEnabled) updateHUDStatus('READY UP (MANUAL)');
    else if (hasClickedReadyUp) updateHUDStatus(currentStatus.text === 'READY AT 10S' ? 'READIED UP' : 'WAITING ON PLAYERS');
    else if (settings.readyLate) updateHUDStatus('READY AT 10S');
    return;
  }

  // Game Found modal with no Ready Up button: you already readied and the others are still deciding (the site keeps "Searching for a match" behind it)
  if (snap.found && !snap.cancelled) {
    updateHUDStatus('WAITING ON PLAYERS');
    return;
  }

  updateHUDStatus(snap.cancel ? 'IN QUEUE' : 'STANDBY');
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
  tryRejoin();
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
      tryReady();  // straight from the countdown's own change
      tryRejoin(); // straight from the page change: timers are slowed in hidden tabs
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

  // The match header: the smallest block around the "5vs5" format label that holds the score, or the "vs" that stands in for it
  function findHeader() {
    const start = textNodes(document.body).find((n) => /^\d\s*vs\s*\d$/i.test(n.nodeValue.trim()));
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
  function updateHeader(first, second, flashFirst, flashSecond) {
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
    if (busy || !id || id === doneId || (document.hidden && !isArmed(id))) return;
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
        // Backup: the match is over but the page does not show Rejoin Queue yet, so refresh once
        setTimeout(() => {
          if (!isBotEnabled || matchId() !== id || !isArmed(id) || findByText('rejoinqueue') || sessionStorage.getItem('aq-reloaded') === id) return;
          sessionStorage.setItem('aq-reloaded', id);
          location.reload();
        }, 500);
        return;
      }
      if (!scored.length) { return; } // not started yet: nothing to show

      const live = open || scored[scored.length - 1];
      const sig = scored.map((m) => `${m.id}:${m.firstScore}-${m.secondScore}`).join('|');
      const moved = lastSig !== '' && sig !== lastSig;
      const header = updateHeader(
        live.firstScore, live.secondScore,
        moved && prevLive && prevLive.a !== live.firstScore,
        moved && prevLive && prevLive.b !== live.secondScore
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

  const nearEnd = () => liveScore && liveScore.id === matchId() && isArmed(liveScore.id) && Math.max(liveScore.a, liveScore.b) >= FAST_SCORE;

  (function loop() {
    sync().finally(() => setTimeout(loop, fails ? BACKOFF_MS[Math.min(fails, BACKOFF_MS.length) - 1] : nearEnd() ? 1000 : noHeader && noHeader < 8 ? 1500 : POLL_MS));
  })();
  // The site changes pages without reloading: pick a new match up within a second instead of waiting for the next poll
  setInterval(() => { const id = matchId(); if (id && id !== lastId) sync(); }, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
})();
