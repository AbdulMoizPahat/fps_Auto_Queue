// --- Config ---
const SIZE_SCALE = { S: 0.9, M: 1, L: 1.2 };
// The HUD's real scale: your size, one notch smaller on a small window or high browser zoom (keeps the wheel and the HUD clear of the page)
const hudScale = () => {
  const base = SIZE_SCALE[settings.size] || 1;// --- Config ---
const SIZE_SCALE = { S: 0.9, M: 1, L: 1.2 };
// The HUD's real scale: your size, one notch smaller on a small window or high browser zoom (keeps the wheel and the HUD clear of the page)
const hudScale = () => {
  const base = SIZE_SCALE[settings.size] || 1;
  const small = window.innerWidth < 900 || window.innerHeight < 620;
  return small ? Math.max(0.78, +(base - 0.12).toFixed(2)) : base;
};
const SKINS = ['carbon', 'liquid', 'minimal'];
const WHEEL_LAYOUTS = ['wheel', 'tokens']; // settings wheel: arc | text row

const DEFAULTS = {
  enabled: true,     // bot on/off, persisted across refreshes
  joinTimeoutMin: 1,  // stop the bot if it can't get into the queue in this many minutes (0 = off)
  autoReady: true,
  readyLate: false,   // false = click Ready Up instantly, true = wait until ~10s are left
  size: 'S',
  skin: 'liquid',     // HUD look: 'carbon' | 'liquid' | 'minimal'
  wheelLayout: 'wheel', // settings wheel layout: 'wheel' (arc) | 'tokens' (text row)
  effects: 'full',    // 'full' | 'lite' (lite = no blur/grain/heavy animations)
  score: true,        // live score sync on match pages
  welcomed: false,    // the first-run welcome card was dismissed
};

// Colour tokens: every status / ring / sweep colour lives here, so one edit retunes the whole HUD
const STATE = {
  off: '#ef4444',        // banned / left queue / timed out, urgent countdown, power-down tone
  paused: '#94a3b8',     // paused by you: neutral, not an error
  standby: '#94a3b8',    // bot on, waiting for the Play button (also the Play hub)
  standbyTone: '#22c55e',// the eye's tone while STANDBY
  joining: '#eab308',    // clicking Play, manual ready-up, amber stage of the ring
  queue: '#38bdf8',      // in queue, full stage of the ring
  readied: '#22c55e',    // readied up, match finished
  waiting: '#2dd4bf',    // waiting on other players
  elsewhere: '#64748b',  // another tab owns Play
  match: '#a78bfa',      // match page phases
  boot: '#4ade80',       // boot-up sweep
  stop: '#94a3b8',       // power-down pulse: neutral slate (red is only for real errors)
  score: '#facc15',      // a round was scored
};

// Real damped springs as CSS linear() easing (falls back to a bezier where unsupported)
function springCurve(c, w, n = 28) {
  const pts = Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    return i === 0 ? 0 : i === n ? 1 : +(1 - Math.exp(-c * t) * Math.cos(w * t)).toFixed(3);
  });
  return `linear(${pts.join(', ')})`;
}
const HAS_LINEAR = typeof CSS !== 'undefined' && CSS.supports('animation-timing-function', 'linear(0, 1)');
const SPRING = HAS_LINEAR ? springCurve(7, 10) : 'cubic-bezier(.34,1.56,.64,1)';
const SPRING_SOFT = HAS_LINEAR ? springCurve(8, 8) : 'cubic-bezier(.34,1.3,.64,1)';

// Registered custom properties: the wheel icons sweep out along an arc and the Liquid highlight glides toward the cursor.
// Chromium only; elsewhere the icons slide in straight and the highlight stays put.
const PROPS_OK = (() => {
  try {
    if (!CSS.supports('translate', 'calc(cos(10deg) * 1px)')) return false;
    const reg = (name, syntax, initialValue, inherits) => {
      try { CSS.registerProperty({ name, syntax, inherits, initialValue }); } catch (err) { /* already registered */ }
    };
    reg('--ca', '<angle>', '0deg', false);
    reg('--cr', '<length>', '0px', false);
    reg('--hx', '<percentage>', '18%', true);
    reg('--hy', '<percentage>', '-12%', true);
    return true;
  } catch (err) {
    return false;
  }
})();

const BASE_TRANSITION = `opacity 0.3s ease, translate 0.2s ease, box-shadow 0.3s ease, width 0.45s ${SPRING_SOFT}, filter 0.3s ease, bottom 0.2s ease, border-color 0.3s ease, transform 0.35s ${SPRING}, border-radius 0.3s ease, backdrop-filter 0.3s ease, --hx 0.3s ease-out, --hy 0.3s ease-out`;
const TICKS = 15;     // segments in the reactor ring (join-timeout countdown)
const TICK_W = 1.5;   // tick thickness in ring units

// --- State ---
let settings = { ...DEFAULTS };
let isBotEnabled = DEFAULTS.enabled;
let isAutoReadyEnabled = DEFAULTS.autoReady;
const CLICK_MS = 250;   // fixed gap between Play clicks (350 was too slow to get into the queue)
const READY_WINDOW_S = 30, READY_LEFT_S = 10; // the site gives 30s to ready up; late mode clicks when this many seconds are left
let readyLeft = null;   // seconds left in the Ready Up window (the site's own countdown, stopwatch as fallback); null when no modal
let readySince = 0;                           // when the Ready Up button first showed (fallback if the countdown can't be read)
let lastClickTime = 0;
let hasClickedReadyUp = false;
const REQUEUE_MS = 30000; // no Play clicks for this long after someone fails to ready up (site shows Play again after ~10-15s; 45000 if still clicking too early)
let placedSeen = false;   // the "placed back in the queue" toast was showing on the previous tick
let requeueUntil = 0;     // no Play clicks before this time
let joinDeadline = null;  // timestamp when the join timeout stops the bot
let leftQueueSeen = false;
let banCount = 0;
let pauseReason = null;   // true after an auto-pause: the HUD stays open as the pill (with the reason caption) until you tap the eye or the pill

let currentStatus = { text: 'PAUSED', color: STATE.paused };

let renderToggleState = null;
let hudApi = null;
let hudAbort = null;

// True when the HUD should show as the small pill / orb (always, once the welcome card is dismissed)
function collapsed() {
  return settings.welcomed; // after the welcome card the HUD is only ever the small eye / pill
}

const CLICKABLE = 'button, div[role="button"], a';
const BAN_PHRASE = 'banned from playing in queues';

// Corner insets: the right side has a site button, so leave just enough room for it
const DOCK_PAD = { right: 72, bottom: 24 };
const TIP_GAP = 36; // extra room beside the site's open right toolbar so its tooltips stay visible
const edgeR = (panelR) => Math.max(DOCK_PAD.right, panelR ? panelR + 14 + TIP_GAP : 0);
const GLIDE = 'cubic-bezier(.22,1,.36,1)'; // smooth decelerate, no overshoot (drop, dodging side panels)

// Every status in one place: colour, pill label, plain-English subline, eye face, status icon, and whether the loop should run fast
const STATE_BASE = { color: STATE.match, sub: 'Match in progress', eye: 'idle', glyph: '', fast: false };
const STATES = {
  'PAUSED': { color: STATE.paused, sub: 'Tap to start · hold for settings' },
  'STANDBY': { color: STATE.standby, sub: 'Waiting for the Play button', fast: true },
  'JOINING QUEUE...': { color: STATE.joining, label: 'JOINING...', glyph: 'spin', fast: true, sub: 'Clicking Play for you' },
  'REQUEUEING': { color: STATE.queue, eye: 'radar', fast: true, sub: 'Somebody did not ready up · Play is held until the timer ends' },
  'IN QUEUE': { color: STATE.queue, label: 'IN QUEUE...', eye: 'radar', sub: () => (isAutoReadyEnabled ? 'Searching · auto-ready is on' : 'Searching · you press Ready') },
  'READY UP (MANUAL)': { color: STATE.joining, label: 'READY UP!', eye: 'wide', fast: true, sub: 'Click Ready Up yourself' },
  'READIED UP': { color: STATE.readied, eye: 'happy', glyph: '✓', fast: true, sub: 'Ready clicked for you' },
  'WAITING ON PLAYERS': { color: STATE.waiting, label: 'WAITING', glyph: 'spin', sub: 'Waiting for the others' },
  'READY AT 10S': { color: STATE.joining, label: 'READY AT 10S', glyph: 'spin', fast: true, sub: 'Will click Ready Up with about 10s left' },
  'ACTIVE ELSEWHERE': { color: STATE.elsewhere, label: 'ELSEWHERE', eye: 'away', sub: 'Another tab clicks Play · tap the eye to take over' },
  'PLAY HUB': { color: STATE.standby, sub: 'Pick a queue · bot ignores this page' },
  'MAP VETO': { eye: 'scan' },
  'PICKING PLAYERS': { label: 'PICKING', eye: 'scan' },
  'SERVER VOTE': { eye: 'scan' },
  'MATCH FINISHED': { color: STATE.readied, label: 'FINISHED', glyph: '✓', sub: 'This match is over' },
  'BANNED (PAUSED)': { color: STATE.off, label: 'BANNED', sub: 'The site says you are banned' },
  'LEFT QUEUE (PAUSED)': { color: STATE.off, label: 'LEFT QUEUE', sub: 'You left the queue' },
  'JOIN TIMEOUT (PAUSED)': { color: STATE.off, label: 'TIMED OUT', sub: 'Could not get in in time' },
};
const stateOf = (text) => ({ ...STATE_BASE, ...STATES[text] });

// Match page phases, checked in order (first text match wins)
const MATCH_PHASES = [
  ['REJOIN QUEUE', 'MATCH FINISHED'],
  ['MAP VETO', 'MAP VETO'],
  ['MAP SELECT', 'MAP VETO'],
  ['PLAYER PICKER', 'PICKING PLAYERS'],
  ['LOCATION PICKER', 'SERVER VOTE']
];

// Inline SVG icons (stroke = currentColor)
const ICONS = {};
ICONS.drop = '<path d="M12 2.7l5.7 5.7a8 8 0 1 1-11.4 0z"/>';
ICONS.size = '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>';
ICONS.check = '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16 9.5"/>';
ICONS.timer = '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M9.5 2h5"/>';
ICONS.trophy = '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>';
ICONS.layout = '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>';
ICONS.tap = '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/>';
ICONS.hold = '<circle cx="12" cy="12" r="8" opacity=".35"/><path d="M12 4a8 8 0 0 1 8 8"/><circle cx="12" cy="12" r="1.5"/>';
ICONS.mouse = '<rect x="7" y="3" width="10" height="18" rx="5"/><path d="M12 3v7"/>';
ICONS.warn = '<path d="M12 3.5 2.8 20h18.4z"/><path d="M12 10v4.5M12 17.4v.1"/>';
ICONS.lock = '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>';
const svgIcon = (inner) => `<svg viewBox="0 0 24 24" aria-hidden="true">${inner.replace(/<(path|circle)/g, '<$1 pathLength="1"')}</svg>`;

// Film grain: tiny tiled SVG noise (percent-encoded data URI)
const GRAIN = (() => {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 96;
    const g = c.getContext('2d');
    const img = g.createImageData(96, 96);
    for (let k = 0; k < img.data.length; k += 4) {
      img.data[k] = img.data[k + 1] = img.data[k + 2] = 255;
      img.data[k + 3] = Math.random() * Math.random() * 14; // squared noise: mostly faint, a few brighter specks
    }
    g.putImageData(img, 0, 0);
    return `url("${c.toDataURL('image/png')}")`;
  } catch (err) {
    return 'linear-gradient(transparent,transparent)';
  }
})();

// HUD stylesheet (lives inside the Shadow DOM, so site CSS can't touch it and vice versa)
const HUD_CSS = `
*{box-sizing:border-box}
[hidden]{display:none!important}
button{font:inherit;color:inherit;background:none;border:none;padding:0;cursor:pointer;
  transition:transform .35s ${SPRING},translate .15s ease,background-color .15s ease,border-color .15s ease,color .15s ease,filter .15s ease,box-shadow .15s ease}
button:active{transform:scale(.96);transition-duration:.08s}
.rb:active,.sb:active{transform:scale(.95)}
button:focus-visible{outline:2px solid var(--ac,var(--tone));outline-offset:3px;box-shadow:0 0 0 6px color-mix(in srgb,var(--ac,var(--tone)) 22%,transparent)}
.rb:focus-visible,.sb:focus-visible{box-shadow:0 6px 16px rgba(0,0,0,.42),0 0 0 6px color-mix(in srgb,var(--ac,var(--tone)) 22%,transparent)}
.num{font-variant-numeric:tabular-nums;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:800;font-size:12px}

.hud{--tone:#ef4444;--hl:rgba(255,255,255,.12);--r:28px;position:fixed;z-index:9999999;width:250px;overflow:hidden;
  background:${GRAIN},linear-gradient(180deg,rgba(255,255,255,.05),rgba(255,255,255,0) 45%),rgba(13,17,23,.95);backdrop-filter:blur(12px) saturate(1.5);
  border:1px solid rgba(255,255,255,.1);border-radius:var(--r);
  box-shadow:inset 0 1px 0 var(--hl),var(--pin,inset 0 0 0 0 transparent),0 2px 6px rgba(0,0,0,.35),var(--sx,0px) calc(12px + var(--lift,0) * 6px) calc(32px + var(--lift,0) * 10px) rgba(0,0,0,.6);
  font:12px Inter,-apple-system,system-ui,sans-serif;color:#e2e8f0;user-select:none;
  transition:${BASE_TRANSITION}}

/* cursor is on the site's side toolbar next to the HUD: step aside so the site's tooltips are readable */
.hud.ghost{opacity:0!important;pointer-events:none!important}
.hud.run{--hl:color-mix(in srgb,var(--tone) 55%,transparent)}
/* hover lift (class set from JS so the 2px rise can't flicker at the bottom edge) and press-in depth while the eye is held */
.hud.lift{--lift:1;translate:0 -2px}
.hud.press{--lift:0;--hl:rgba(255,255,255,.04);--pin:inset 0 3px 9px rgba(0,0,0,.55);translate:0 1px}


/* header: the eye is the whole HUD */
.hdr{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:30px 10px 12px;transition:padding .28s ease}
.ring{position:relative;display:flex;flex-shrink:0;width:88px;height:88px;cursor:pointer;transition:width .35s ${SPRING_SOFT},height .35s ${SPRING_SOFT}}
.ring svg{width:100%;height:100%;overflow:visible}
.ring:focus-visible{outline:2px solid var(--ac,var(--tone));outline-offset:4px;border-radius:50%;box-shadow:0 0 0 7px color-mix(in srgb,var(--ac,var(--tone)) 22%,transparent)}
.tick{stroke:rgba(255,255,255,.14);stroke-width:${TICK_W};stroke-linecap:round;transition:stroke .25s ease,filter .25s ease}
.tick.lit{filter:drop-shadow(0 0 3px var(--rc,#38bdf8))}
.halo{fill:none;stroke:var(--tone);stroke-width:1;opacity:.3;transition:stroke .3s ease}
.ping{fill:none;stroke:var(--tone);stroke-width:1.5;opacity:0;transform-box:fill-box;transform-origin:center}

/* crosshair: the dot follows the cursor */
.lid{transform-box:fill-box;transform-origin:center;transition:translate .14s ease-out}
.pgroup{transition:transform .14s ease-out}
.ring.slow .pgroup{transition:transform .7s ease-in-out}
.ring.slow .lid{transition:translate .7s ease-in-out}
.ring.slow .halo{transition:stroke .3s ease,opacity .3s ease,transform .3s ease,translate .7s ease-in-out}
.pupil{stroke:none;transform-box:fill-box;transform-origin:center;transition:fill .3s ease,opacity .25s ease}
/* last 10s of the join timeout: the dot gives way to a big countdown digit */
.count{font:900 10px ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;fill:var(--rc,var(--tone));text-anchor:middle;dominant-baseline:central;
  paint-order:stroke;stroke:rgba(8,12,20,.85);stroke-width:2.2px;stroke-linejoin:round;
  transform-box:fill-box;transform-origin:center;opacity:0;pointer-events:none;transition:opacity .2s ease}
.hud.counting .count{opacity:1}
.hud.counting .pupil{visibility:hidden}

.status{flex:none;width:100%;min-width:0;display:flex;align-items:center;justify-content:center;gap:6px;text-align:center}
.txt{min-width:0;max-width:100%;display:flex;flex-direction:column;justify-content:center;align-items:center}
.stext{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font:800 12px ui-monospace,SFMono-Regular,Menlo,monospace;text-transform:uppercase;letter-spacing:.12em;color:var(--tone);transition:color .3s ease,text-shadow .3s ease}
.ssub{min-width:0;max-width:100%;margin-top:3px;white-space:normal;text-align:center;
  font:600 12px/1.3 Inter,-apple-system,system-ui,sans-serif;letter-spacing:.2px;color:#cbd5e1}
.min .ssub{display:none}
/* dark scrim behind the status text on the see-through Liquid skin; its strength follows the page behind the HUD (--sa) */
.hud[data-skin=liquid] .txt{position:relative;isolation:isolate}
.hud[data-skin=liquid] .txt::before{content:'';position:absolute;inset:-3px -9px;z-index:-1;border-radius:9px;background:rgba(8,12,22,var(--sa,.3));transition:background-color .4s ease;pointer-events:none}
.hud.run .stext{text-shadow:0 0 8px color-mix(in srgb,var(--tone) 60%,transparent)}
.hx{display:none}
.min .hx{display:inline-block}
.hx.num{min-width:38px;text-align:right}
.tag{flex-shrink:0;font-size:12px;font-weight:800;padding:1px 5px;border-radius:4px;
  color:#4ade80;background:rgba(34,197,94,.2);border:1px solid rgba(34,197,94,.4)}
.reset:active{box-shadow:inset 0 2px 4px rgba(0,0,0,.45)}

/* orb: paused + collapsed = just the ring */
.hud.orb .status,.hud.orb .hx{display:none}
.hud.orb[data-skin]{--r:999px}

/* body */
.body{width:248px;display:grid;grid-template-rows:1fr;padding:10px 12px;overflow:hidden;
  transition:grid-template-rows .32s cubic-bezier(.2,.8,.2,1),opacity .2s ease,padding .32s cubic-bezier(.2,.8,.2,1),visibility .32s}
.bin{min-height:0;overflow:hidden;display:flex;flex-direction:column;gap:10px}
.min .body{grid-template-rows:0fr;opacity:0;visibility:hidden;padding-top:0;padding-bottom:0}
.acts{display:flex;gap:6px}
.reset{flex:1;display:flex;align-items:center;justify-content:center;min-height:32px;padding:0;font-size:12px;font-weight:800;letter-spacing:.5px;color:#cbd5e1;
  border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);border-radius:6px;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.14),inset 0 -1px 0 rgba(0,0,0,.3)}
.reset:hover{border-color:#ef4444;color:#ef4444}
.reset.pop:hover{border-color:var(--ac);color:var(--ac)}

.tip{position:fixed;left:0;top:0;z-index:10000000;max-width:240px;padding:6px 10px;border-radius:10px;white-space:pre-line;
  --tb:#0e131c;--tbd:rgba(255,255,255,.16);background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,0) 60%),var(--tb);border:1px solid var(--tbd);
  box-shadow:0 6px 16px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.14);
  color:#dbe4f0;font:600 12px/1.35 Inter,-apple-system,system-ui,sans-serif;
  pointer-events:none;opacity:0;visibility:hidden;transform:scale(.92);transform-origin:var(--ax,50%) 100%;
  transition:opacity .14s ease,transform .22s cubic-bezier(.22,1,.36,1)}
.tip.below{transform-origin:var(--ax,50%) 0}
.tip.free{transform-origin:50% 50%}
.tip.free::after{display:none}
.tip.show{opacity:1;visibility:visible;transform:none}
.tip::after{content:'';position:absolute;left:var(--ax,50%);width:8px;height:8px;background:var(--tb);border:1px solid var(--tbd);transform:translateX(-50%) rotate(45deg)}
.tip:not(.below)::after{bottom:-5px;border-top:0;border-left:0}
.tip.below::after{top:-5px;border-bottom:0;border-right:0}
/* Undo pill after Reset: same surface as the wheel buttons and tooltips */
.undo{position:fixed;left:0;top:0;z-index:10000000;display:flex;align-items:center;gap:10px;padding:6px 6px 6px 12px;border-radius:12px;
  background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,0) 60%),#0e131c;border:1px solid rgba(255,255,255,.16);
  box-shadow:0 6px 16px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.14);
  color:#dbe4f0;font:600 12px/1.35 Inter,-apple-system,system-ui,sans-serif;white-space:nowrap;
  opacity:0;visibility:hidden;translate:0 6px;transition:opacity .18s ease,translate .28s cubic-bezier(.22,1,.36,1),visibility .28s}
.undo.show{opacity:1;visibility:visible;translate:0 0}
.undo button{padding:5px 10px;border-radius:8px;font:800 11px/1 Inter,-apple-system,system-ui,sans-serif;letter-spacing:.08em;color:var(--ac,#7dd3fc);background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.16)}
.undo button:hover{background:rgba(255,255,255,.14)}
.hud.alert .status{cursor:pointer}

/* skins: the plain glass look above is the base; carbon / liquid / flat override it */
.hud[data-skin=carbon]{background:repeating-linear-gradient(45deg,rgba(255,255,255,.035) 0 2px,transparent 2px 6px),#0b0d10;
  backdrop-filter:none;border-color:rgba(255,255,255,.14)}
/* liquid: calm frosted glass. A soft blur and a steady slate tint, so the page behind the HUD only shows as a gentle haze
   (never its own colours). The tint strength (--ga) still follows how light or dark the page is (data-bd = dark / mid / light) */
.hud[data-skin=liquid]{--ac:#7dd3fc;--ga:.55;--sa:.3;
  background:linear-gradient(135deg,rgba(255,255,255,.12),rgba(255,255,255,.03) 45%,rgba(255,255,255,.06));
  backdrop-filter:blur(18px) saturate(.9);border-color:rgba(255,255,255,.22);
  box-shadow:inset 0 1px 1px rgba(255,255,255,.4),inset 0 -1px 1px rgba(255,255,255,.1),var(--pin,inset 0 0 0 0 transparent),0 2px 6px rgba(0,0,0,.25),var(--sx,0px) calc(14px + var(--lift,0) * 6px) calc(36px + var(--lift,0) * 10px) rgba(0,0,0,.4)}
.hud[data-skin=liquid][data-bd=dark]{--ga:.45;--sa:.15}
.hud[data-skin=liquid][data-bd=light]{--ga:.75;--sa:.5}
.hud[data-skin=liquid]::before{content:'';position:absolute;inset:0;z-index:-1;border-radius:inherit;pointer-events:none;background:rgb(40,52,72);opacity:var(--ga,.3);transition:opacity .4s ease}
.hud[data-skin=liquid]::after{content:'';position:absolute;inset:0;border-radius:inherit;pointer-events:none;mix-blend-mode:screen;opacity:.4;transition:opacity .15s ease;
  background:radial-gradient(130% 70% at var(--hx,18%) var(--hy,-12%),rgba(255,255,255,.4),transparent 55%)}
.hud[data-skin=liquid].press::after{opacity:.2}
.hud[data-skin=liquid] .stext{font-weight:900;letter-spacing:.1em;text-shadow:0 1px 3px rgba(0,0,0,.55)}
.hud[data-skin=liquid] .ssub{color:#e2e8f0;text-shadow:0 1px 2px rgba(0,0,0,.5)}
.hud[data-skin=liquid] .tick{stroke:rgba(255,255,255,.3)}

.inner{width:100%}



/* accent colour per skin */
.hud:not([data-skin=liquid]){--ac:#38bdf8}
.hud[data-skin=carbon]{--ac:#fbbf24}

/* halo on hover, skin text weights */
.halo{transform-box:fill-box;transform-origin:center;transition:stroke .3s ease,opacity .3s ease,transform .3s ease,translate .14s ease-out}
.hud:hover .halo{opacity:.7;transform:scale(1.25)}
.hud[data-skin=carbon] .stext{font-weight:900;letter-spacing:.06em}
.hud[data-skin=carbon] .tick{stroke-linecap:butt}
.reset{border-radius:max(3px,calc(var(--r) - 6px))}


/* the eye is the whole HUD: tap it to start/stop, hold it for quick settings */
.meta{display:contents}
.hud.min .meta{display:flex;align-items:center;justify-content:center;gap:6px}
.hud.orb .meta{display:none}
.hud.min .meta .hx{position:static;left:auto;top:auto;transform:none;min-width:0;padding:0;border:0;background:none;font-size:12px;letter-spacing:.1em;font-weight:800}
.hud.min .meta .tag:not([hidden])+.hx::before{content:'·';margin-right:6px;color:#94a3b8;opacity:.6}
.hud:not(.min) .hx{display:inline-block;position:absolute;top:11px}
.hud .hx.tag{left:12px}
.hud .hx.num{left:50%;min-width:0;transform:translateX(-50%);text-align:center}
.hud.orb .hdr{padding:8px}
.hud.orb{--r:999px}

/* collapsed core: shrink the eye so the idle HUD stays out of the way (hover/open size is unchanged) */
.hud.min .ring{width:40px;height:40px}
.hud.min .hdr{padding:8px 10px 10px;gap:2px}
.hud.min .stext{font-size:12px}

/* open core HUD: the Auto-Ready chip already shows the state, so the AUTO tag is only for the collapsed pill */
.hud:not(.min) .hx.tag{display:none}

/* ================= eye faces and the wheel ================= */

/* faces: scanning (veto / pick / vote) sweeps the dot, looking away (other tab) nudges it aside */
.hud[data-eye=away] .pgroup{transform:translate(2.3px,-.9px)!important}
.hud[data-eye=scan] .pupil{animation:aq-radar 1.3s ease-in-out infinite}
@keyframes aq-radar{0%,100%{translate:-2.7px 0}50%{translate:2.7px 0}}
.hud.lite .pupil{animation:none!important}

/* radial quick settings around the eye (core layout): right-click or long-press the eye */
.rad{position:absolute;inset:0;pointer-events:none;z-index:3}
.rb{position:absolute;left:50%;top:50%;width:32px;height:32px;margin:-16px 0 0 -16px;display:flex;align-items:center;justify-content:center;
  border-radius:50%;color:#dbe4f0;background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,0) 60%),rgba(14,19,28,.92);border:1px solid rgba(255,255,255,.12);
  box-shadow:0 6px 16px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.14);
  translate:0 0;scale:.6;opacity:0;visibility:hidden;pointer-events:none;
  transition:translate .32s cubic-bezier(.22,1,.36,1),scale .32s cubic-bezier(.22,1,.36,1),opacity .18s ease,visibility .32s,background-color .18s ease,border-color .18s ease,color .18s ease}
.rb::before{content:'';position:absolute;inset:-7px;border-radius:50%}
.rv{position:absolute;left:50%;top:50%;translate:calc(-50% + var(--lx,0) * (50% + 22px)) calc(-50% + var(--ly,1) * (50% + 20px));white-space:nowrap;pointer-events:none;
  font:700 12px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.03em;color:#cbd5e1;
  text-shadow:0 1px 2px rgba(0,0,0,.95),0 0 6px rgba(0,0,0,.85)}
.rb.on .rv{color:#4ade80}
.rb:hover .rv,.rb.aim .rv,.rb.parent .rv{color:var(--ac)}
.rb svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.hud.rad-open .rb{translate:var(--x) var(--y);scale:calc(1 + var(--prox,0) * .1);opacity:1;visibility:visible;pointer-events:auto;transition-delay:calc(var(--i) * 18ms)}
.rb:hover{background:linear-gradient(180deg,rgba(255,255,255,.1),rgba(255,255,255,0) 60%),color-mix(in srgb,var(--ac) 22%,rgba(14,19,28,.94));border-color:color-mix(in srgb,var(--ac) 70%,transparent);color:var(--ac)}
/* weapon wheel: while you hold and flick, the icon you are pointing at lights up a little */
.hud .rb.aim{background:linear-gradient(180deg,rgba(255,255,255,.1),rgba(255,255,255,0) 60%),color-mix(in srgb,var(--ac) 22%,rgba(14,19,28,.94));border-color:color-mix(in srgb,var(--ac) 70%,transparent);color:var(--ac)}
.hud.rad-open .rb.aim{scale:1.1;transition-delay:0s}
.hud .rb.on,.hud .rb.on:hover,.hud .rb.on.aim{color:#4ade80;border-color:rgba(74,222,128,.7);background:linear-gradient(180deg,rgba(255,255,255,.1),rgba(255,255,255,0) 60%),rgba(34,197,94,.3)}
.hud .rb.off{color:#94a3b8}
.hud .rb.off:hover,.hud .rb.off.aim{color:var(--ac)}
.hud.rad-open .status,.hud.rad-open .hx{opacity:.12;pointer-events:none}
.status,.hx{transition:opacity .2s ease}

/* sub-rings: an icon with options (speed, skin, size, effects) fans a second ring of choices out past the first.
   The HUD stops clipping while the ring is open so the choices can reach past its edge. */
.hud.rad-open{overflow:visible}
.sb{position:absolute;left:50%;top:50%;min-width:38px;height:28px;padding:0 5px;display:flex;align-items:center;justify-content:center;
  border-radius:14px;color:#dbe4f0;background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,0) 60%),rgba(14,19,28,.94);border:1px solid rgba(255,255,255,.12);
  box-shadow:0 6px 16px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.14);
  font:700 12px/1 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;
  translate:calc(var(--px) - 50%) calc(var(--py) - 50%);scale:.6;opacity:0;visibility:hidden;pointer-events:none;
  transition:translate .3s cubic-bezier(.22,1,.36,1),scale .3s cubic-bezier(.22,1,.36,1),opacity .16s ease,visibility .3s,border-color .18s ease,color .18s ease,background-color .18s ease}
.sb::before{content:'';position:absolute;inset:-6px;border-radius:20px}
.sb.sw{font-size:0;width:28px;min-width:0;padding:0;height:28px;border-radius:50%}
.sb.sw::before{border-radius:50%}
.sb.sw.cur::after{content:'';position:absolute;width:8px;height:4px;left:50%;top:50%;margin:-4px 0 0 -4px;border-left:2px solid #fff;border-bottom:2px solid #fff;rotate:-45deg;filter:drop-shadow(0 0 2px rgba(0,0,0,.8))}
.hud.rad-open .sb.shown{translate:calc(var(--x) - 50%) calc(var(--y) - 50%);scale:1;opacity:1;visibility:visible;pointer-events:auto;transition-delay:calc(var(--j) * 20ms)}
.sb:hover,.sb.aim{border-color:color-mix(in srgb,var(--ac) 70%,transparent);color:var(--ac)}
.hud.rad-open .sb.shown.aim{scale:1.08;transition-delay:0s}
.sb.cur{color:var(--ac);border-color:var(--ac);background-color:color-mix(in srgb,var(--ac) 20%,rgba(14,19,28,.94))}
.rb.parent{background:color-mix(in srgb,var(--ac) 22%,rgba(14,19,28,.94));border-color:color-mix(in srgb,var(--ac) 70%,transparent);color:var(--ac)}

/* detached chip: collapsed + active = the ring floats on its own round dial, a small label chip sits under it (no pill) */
.chip{display:contents}
.hud.min:not(.orb)[data-skin]{--chipbg:rgba(13,17,23,.94);--chipbd:rgba(255,255,255,.14);background:none!important;backdrop-filter:none!important;border-color:transparent!important;box-shadow:none!important;overflow:visible}
.hud.min:not(.orb)[data-skin=liquid]{--chipbg:rgba(30,40,58,.94)}
.hud.min:not(.orb)[data-skin=carbon]{--chipbg:#0b0d10}
.hud.min:not(.orb)[data-skin=minimal]{--chipbg:#0f1319}
.hud.min:not(.orb)[data-skin=liquid]::before,.hud.min:not(.orb)[data-skin=liquid]::after{display:none}
.hud.min:not(.orb) .hdr{display:flex;flex-direction:column;align-items:center;justify-content:flex-start;gap:6px;padding:4px 0 0}
.hud.min:not(.orb) .ring{width:56px;height:56px;border-radius:50%;background:var(--chipbg);border:1px solid var(--chipbd);box-shadow:0 4px 14px rgba(0,0,0,.45);transition:width .35s ${SPRING_SOFT},height .35s ${SPRING_SOFT},border-color .3s ease}
.hud.min:not(.orb) .chip{display:flex;flex-direction:column;align-items:center;gap:0;max-width:100%;padding:0}
.hud.run:not(.orb) .ring,.hud.alert:not(.orb) .ring{border-color:color-mix(in srgb,var(--tone) 55%,rgba(255,255,255,.14))}
/* no box: the label sits on the page with a soft shadow and a thin line in the state colour under it */
.hud.min:not(.orb) .status{position:relative;width:auto;justify-content:center;text-align:center;padding-bottom:5px}
.hud.min:not(.orb) .status::after{content:'';position:absolute;left:0;right:0;bottom:0;height:2px;border-radius:1px;background:var(--tone);transition:background-color .3s ease}
.hud.min:not(.orb) .stext,.hud.min:not(.orb) .hx{text-shadow:0 1px 3px rgba(0,0,0,.9),0 0 8px color-mix(in srgb,var(--tone) 45%,transparent)}
.hud.min:not(.orb) .txt{align-items:center}
.hud.min:not(.orb) .meta{display:flex;justify-content:center;margin-top:3px;max-height:24px;overflow:hidden;transition:max-height .25s cubic-bezier(.22,1,.36,1),margin-top .25s cubic-bezier(.22,1,.36,1),opacity .2s ease}
/* nothing under the label (no AUTO tag, no clock): drop the row so the chip is just the label */
.hud.min:not(.orb) .meta:not(:has(.hx:not([hidden]))){max-height:0;margin-top:0;opacity:0}
.hud.orb .chip{display:none}
/* outer arc: drains smoothly with the join timeout / Ready Up window (fills during the re-queue wait); only on the collapsed HUD */
.tmo{fill:none;stroke:var(--rc,var(--tone));stroke-width:1.1;stroke-linecap:round;stroke-dasharray:0 100;opacity:0;pointer-events:none;transition:stroke-dasharray 1s linear,opacity .25s ease,stroke .3s ease}
.hud.min:not(.orb) .tmo.on{opacity:.85}
.meta,.meta .hx,.stext{white-space:nowrap}

/* smooth sideways glide when the HUD dodges a site panel or snaps to a corner */
.hud.glide{transition:${BASE_TRANSITION},left .45s ${GLIDE},right .45s ${GLIDE}}

/* Lite effects: no blur or grain; lighter on slower GPUs */
.hud.lite{backdrop-filter:none!important;background:rgba(13,17,23,.97)!important}
.hud.lite[data-skin=liquid]{background:rgba(30,40,58,.97)!important}
.hud.lite[data-skin=carbon]{background:#0b0d10!important}
.hud.lite[data-skin=liquid]::before,.hud.lite[data-skin=liquid]::after{display:none!important}

/* hold-to-open arc around the eye */
.holdarc{fill:none;stroke:var(--tone);stroke-width:1.4;stroke-linecap:round;stroke-dasharray:100;stroke-dashoffset:100;opacity:0;pointer-events:none}

/* settings sections: BOT heading + collapsible LOOK */
.shead{display:flex;align-items:center;justify-content:space-between;width:100%;padding:0 2px;font-size:12px;font-weight:800;letter-spacing:.12em;color:#94a3b8;text-align:left}
/* first-run welcome card: stays until you tap GOT IT */
.welcome{display:flex;flex-direction:column;gap:6px;padding:9px 10px;border-radius:10px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.16)}
.wl{display:flex;align-items:flex-start;gap:8px;font:600 12px/1.35 Inter,-apple-system,system-ui,sans-serif;color:#e2e8f0;white-space:normal;transition:opacity .3s ease}
.wi{flex:none;display:flex;margin-top:1px;color:var(--tone);transition:color .3s ease}
.wi svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.wl.done{opacity:.55}
.wl.done .wi{color:#4ade80}
.wl b{color:var(--tone);font-weight:800}

/* skin: flat (minimal): solid, no glow, no grain, no blur */
.hud[data-skin=minimal]{--r:14px;--ac:#94a3b8;background:#0f1319;backdrop-filter:none;border-color:rgba(255,255,255,.12);
  box-shadow:var(--pin,inset 0 0 0 0 transparent),0 calc(6px + var(--lift,0) * 4px) calc(18px + var(--lift,0) * 8px) rgba(0,0,0,.5)}
.hud[data-skin=minimal] .stext{font-weight:700;letter-spacing:.08em;text-shadow:none}
.hud[data-skin=minimal] .tick{stroke:rgba(255,255,255,.2)}
.hud.lite[data-skin=minimal]{background:#0f1319!important}

/* paused orb: wears the chosen skin. A plain dim dial; the crosshair takes the skin accent while you have it paused.
   Hover tints it green, so it reads as "tap to start" */
.hud.orb .halo{opacity:0!important}
.hud.orb .tick{stroke:rgba(255,255,255,var(--tk,.45))}
.hud[data-bd=mid]{--tk:.6}
.hud[data-bd=light]{--tk:.85}
.hud.orb.calm .ring{--tone:var(--ac)}
.hud.orb .ring:hover{--tone:#4ade80}

/* wheel track (faint arc the icons sit on) and aim ray (eye -> cursor while you hold) */
.ring .track{position:absolute;left:50%;top:50%;width:1px;height:1px;overflow:visible;pointer-events:none}
.track path{fill:none;stroke:rgba(255,255,255,.07);stroke-width:44;stroke-linecap:round;stroke-dasharray:100;stroke-dashoffset:100;opacity:0;
  transition:stroke-dashoffset .45s cubic-bezier(.2,.8,.2,1),opacity .2s ease}
.hud.rad-open .track path{stroke-dashoffset:0;opacity:1}
.hud.sub-open .track path{opacity:.6}
.ray{position:absolute;left:50%;top:50%;width:0;height:1.5px;border-radius:1px;transform-origin:0 50%;pointer-events:none;opacity:0;
  background:linear-gradient(90deg,var(--ac),transparent);transition:opacity .15s ease}
.hud.aiming .ray{opacity:.8}

/* native squircle corners (Chromium 139+) on the small controls; the big glass panel stays a plain rounded rect (faster to paint) */
@supports (corner-shape:squircle){
  .reset{corner-shape:squircle}
}

/* more contrast: stronger borders on the HUD and its controls */
@media (prefers-contrast:more){
  .hud{border-color:rgba(255,255,255,.85)!important}
  .reset{border-color:rgba(255,255,255,.7)!important}
  .rb,.sb{border-color:currentColor!important}
}

.xh{fill:none;stroke:var(--tone);stroke-width:1.1;stroke-linecap:round;transform-box:fill-box;transform-origin:center;transition:stroke .3s ease,scale .3s ease,opacity .25s ease}
.pupil{fill:var(--tone)}
.hud[data-eye=wide] .xh{scale:1.2}
.hud.counting .xh{opacity:.2}

/* wheel icons sweep out along the circle (needs the registered --ca / --cr); the straight slide above is the fallback */
.hud.arc .rb{--ca:calc(var(--ang,0deg) - 55deg);--cr:0px;translate:calc(cos(var(--ca)) * var(--cr)) calc(sin(var(--ca)) * var(--cr));
  transition:--ca .36s cubic-bezier(.22,1,.36,1),--cr .36s cubic-bezier(.22,1,.36,1),scale .32s cubic-bezier(.22,1,.36,1),opacity .18s ease,visibility .32s,background-color .18s ease,border-color .18s ease,color .18s ease}
.hud.arc.rad-open .rb{--ca:var(--ang,0deg);--cr:var(--rad,0px);translate:calc(cos(var(--ca)) * var(--cr)) calc(sin(var(--ca)) * var(--cr));transition-delay:calc(var(--i) * 18ms)}
.hud.arc.rad-open.settled .rb,.hud.arc.rad-open .rb.aim{transition-delay:0s}

/* caption above the HUD: the reason for an auto-pause (until you resume or tap it away), or a short notice */
.cap{position:fixed;left:0;top:0;z-index:10000000;max-width:260px;padding:6px 10px;border-radius:10px;cursor:pointer;
  background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,0) 60%),#0e131c;border:1px solid color-mix(in srgb,var(--cc,#ef4444) 60%,rgba(255,255,255,.12));
  box-shadow:0 6px 16px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.14);
  color:#e2e8f0;font:600 12px/1.35 Inter,-apple-system,system-ui,sans-serif;
  opacity:0;visibility:hidden;translate:0 4px;transition:opacity .18s ease,translate .28s cubic-bezier(.22,1,.36,1),visibility .28s}
.cap.show{opacity:1;visibility:visible;translate:0 0}

/* score sync is struggling: the Score button says so */
.hud .rb.warn{color:#fbbf24;border-color:rgba(251,191,36,.7)}
.rb.warn .rv{color:#fbbf24}

/* round 9 */
.xh{transition:stroke .3s ease,scale .3s ease,opacity .25s ease,rotate .45s ${SPRING}}
.hud:not(.run) .xh{opacity:.6}
.hud[data-eye=radar] .xh{scale:.86}
.hud.spin .xh{animation:aq-spin 3s ease-in forwards}
.hud.counting.spin .xh{opacity:.45}
@keyframes aq-spin{to{rotate:180deg}}
.tick{transition:stroke .25s ease,stroke-width .25s ease,filter .25s ease}
.tick.head{stroke-width:${TICK_W + 0.9};filter:drop-shadow(0 0 5px var(--rc,#38bdf8))}
.count{transition:opacity .2s ease,fill .3s ease}
.hx.num{transition:color .3s ease}
.ring{transition:width .35s ${SPRING_SOFT},height .35s ${SPRING_SOFT},translate .2s ease-out}
.stext{position:relative}
.dots i{font-style:normal;animation:aq-dot 1.2s ease-in-out infinite}
.dots i:nth-child(2){animation-delay:.18s}
.dots i:nth-child(3){animation-delay:.36s}
@keyframes aq-dot{0%,70%,100%{opacity:.25}30%{opacity:1}}
.veil{position:fixed;inset:0;z-index:9999998;pointer-events:none;opacity:0;background:radial-gradient(circle at var(--vx,100%) var(--vy,100%),transparent 120px,rgba(0,0,0,.3) 420px);transition:opacity .3s ease}
.veil.on{opacity:1}
.sb{transition:translate .3s cubic-bezier(.22,1,.36,1),scale .4s ${SPRING},opacity .16s ease,visibility .3s,border-color .18s ease,color .18s ease,background-color .18s ease}
.hud.rad-open .sb.shown.aim{scale:1.12}
.rb svg *{stroke-dasharray:1;stroke-dashoffset:1;transition:stroke-dashoffset .5s ease .1s}
.hud.rad-open .rb svg *{stroke-dashoffset:0}
.rp{position:absolute;inset:0;border-radius:inherit;border:1.5px solid var(--ac);pointer-events:none}
.track path.conn{stroke:var(--ac);stroke-width:1.5}
.track path.div{stroke:rgba(255,255,255,.3);stroke-width:1.5}
.ray::after{content:'';position:absolute;right:-2px;top:50%;width:5px;height:5px;margin-top:-2.5px;border-radius:50%;background:var(--ac)}
.tip svg{width:12px;height:12px;margin:-2px 5px 0 0;vertical-align:middle;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.undo{translate:0 16px;scale:.92;transition:opacity .18s ease,translate .28s cubic-bezier(.22,1,.36,1),scale .28s cubic-bezier(.22,1,.36,1),visibility .28s}
.undo.show{scale:1}
/* undo bar: a thin line drains over the few seconds Undo stays available */
.undo{overflow:hidden}
.udrain{position:absolute;left:12px;right:8px;bottom:0;height:2px;border-radius:1px;background:var(--ac,#7dd3fc);opacity:.7;transform-origin:left;transform:scaleX(0)}
/* wheel closing: the icons fold back one after another, last one first */
.hud:not(.rad-open) .rb{transition-delay:calc((4 - var(--i,0)) * 22ms)}
/* choice ring: a thin ring glides to whichever option is current */
.selring{position:absolute;left:50%;top:50%;width:36px;height:36px;border-radius:50%;border:1.5px solid var(--ac);pointer-events:none;opacity:0;translate:calc(var(--sx,0px) - 50%) calc(var(--sy,0px) - 50%);transition:translate .28s cubic-bezier(.22,1,.36,1),width .2s ease,height .2s ease,opacity .18s ease}
.selring.on{opacity:.9;transition-delay:0s,0s,0s,.22s}
/* centre readout: the aimed setting's name and value, just outside the HUD */
.readout{position:absolute;left:50%;translate:-50% 0;white-space:nowrap;pointer-events:none;z-index:4;font:700 12px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.06em;color:var(--ac,#7dd3fc);text-shadow:0 1px 2px rgba(0,0,0,.95),0 0 8px rgba(0,0,0,.85);opacity:0;transition:opacity .15s ease}
.hud.rad-open .readout.on{opacity:1}
/* ---------- settings wheel: glow and the layouts ---------- */
/* on / off: an enabled setting glows green, a disabled one goes quiet */
.hud .rb.on{box-shadow:0 6px 16px rgba(0,0,0,.42),0 0 10px rgba(74,222,128,.38),inset 0 1px 0 rgba(255,255,255,.14)}
.hud .rb.off{color:#64748b;border-color:rgba(255,255,255,.08)}
.hud .rb.off:hover,.hud .rb.off.aim{border-color:color-mix(in srgb,var(--ac) 70%,transparent)}
/* the arc layout keeps the faint track; every other layout hides it (only the rail to the choices stays) */
.hud:not([data-wl=wheel]) .track path:not(.conn){display:none}
/* text row: icon + value as plain text under the HUD, the one you aim at is underlined */
.hud[data-wl=tokens] .rb{width:auto;height:22px;margin:-11px 0 0 0;padding:0 6px;gap:5px;border-radius:5px;color:#dbe4f0;background:none!important;border-color:transparent!important;box-shadow:none!important;text-shadow:0 1px 3px rgba(0,0,0,.95)}
.hud[data-wl=tokens] .rb svg{width:12px;height:12px}
.hud[data-wl=tokens] .rb{display:inline-flex;align-items:center;justify-content:center}
.hud[data-wl=tokens] .rv{position:static;translate:none;font-size:12px;line-height:12px;color:#e2e8f0}
.hud[data-wl=tokens] .rb.on{color:#4ade80}
/* soft lift on aim: the token rises 1px and its text brightens (no box, no glow) */
.hud[data-wl=tokens].arc.rad-open .rb:hover,.hud[data-wl=tokens].arc.rad-open .rb.aim,.hud[data-wl=tokens].arc.rad-open .rb.parent{translate:var(--x) calc(var(--y) - 1px);transition-delay:0s}
.hud[data-wl=tokens] .rb:not(.on):hover,.hud[data-wl=tokens] .rb:not(.on).aim,.hud[data-wl=tokens] .rb:not(.on).parent{color:#fff}
.hud[data-wl=tokens].arc.rad-open .rb{translate:var(--x) var(--y);transition-delay:calc(var(--i) * 18ms)}
/* text row rail: a frosted bar behind the tokens. It draws out from the eye, fades at both ends, has hairline dividers
   and one thin accent line that glides under the token you aim at */
.trail{position:absolute;left:50%;top:50%;height:30px;border-radius:15px;pointer-events:none;opacity:0;
  background:linear-gradient(180deg,rgba(255,255,255,.1),rgba(255,255,255,.04)),rgba(8,12,20,.28);
  -webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);
  -webkit-mask-image:linear-gradient(90deg,transparent 0,#000 22px,#000 calc(100% - 22px),transparent 100%);mask-image:linear-gradient(90deg,transparent 0,#000 22px,#000 calc(100% - 22px),transparent 100%);
  clip-path:inset(0 var(--cr,0px) 0 var(--cl,0px) round 15px);
  transition:clip-path .45s cubic-bezier(.2,.8,.2,1),opacity .2s ease}
.hud[data-wl=tokens].rad-open .trail{opacity:1;clip-path:inset(0 0 0 0 round 15px)}
.trail .tsep{position:absolute;top:50%;width:1px;height:12px;margin-top:-6px;background:rgba(255,255,255,.16)}
.trail .tsep.split{height:18px;margin-top:-9px;background:rgba(255,255,255,.34)}
.trail .tul{position:absolute;left:0;bottom:4px;height:2px;width:8px;border-radius:2px;background:var(--ac);opacity:0;
  transition:opacity .15s ease,translate .22s cubic-bezier(.22,1,.36,1),width .22s cubic-bezier(.22,1,.36,1)}
.trail .tul.on{opacity:1}
@media (prefers-reduced-motion:reduce){.trail,.trail .tul{transition:none}}
.hud[data-wl=tokens] .readout{display:none}
.hud.ghost{transition-duration:.12s,.2s,.3s,.45s,.3s,.2s,.3s,.35s,.3s,.3s,.3s,.3s,.45s,.45s}

/* IN QUEUE: bigger + breathing glow */
@keyframes aq-breathe{0%,100%{text-shadow:0 0 4px color-mix(in srgb,var(--tone) 40%,transparent)}50%{text-shadow:0 0 14px var(--tone)}}
.hud.min[data-eye=radar]:not(.orb) .stext{font-size:14px;animation:aq-breathe 2.4s ease-in-out infinite}
.hud.lite[data-eye=radar] .stext{animation:none}
/* 8: crosshair opens up on hover */
.hud .ring:hover .xh{scale:1.15}
/* 9: border takes the state colour while running or auto-paused */
.hud.run,.hud.alert{border-color:color-mix(in srgb,var(--tone) 55%,rgba(255,255,255,.1))}


/* round 10 */
.ring .dial{transform-origin:14px 14px;transition:scale .25s ease-out}
.hud.press .ring .dial{scale:.93}
.bevel{fill:none;stroke:url(#aq-bev);stroke-width:.7;opacity:0;transition:opacity .3s ease;pointer-events:none}
.hud[data-skin=liquid] .bevel,.hud[data-skin=carbon] .bevel{opacity:1}
.hud[data-skin=minimal] .tick{stroke-dasharray:.01 6;stroke-linecap:round}
.lock{fill:none;stroke:var(--tone);stroke-width:1.2;stroke-linecap:round;stroke-linejoin:round;opacity:0;transition:opacity .25s ease}
.hud.banned .lock{opacity:1}
.hud.banned .xh{opacity:.18!important}
.hud.banned .pupil{opacity:0}
.hud.banned .ring{animation:aq-breath 3.2s ease-in-out infinite}
@keyframes aq-breath{0%,100%{filter:drop-shadow(0 0 0 rgba(239,68,68,0))}50%{filter:drop-shadow(0 0 5px rgba(239,68,68,.75))}}
.rb.off .rv{color:#94a3b8}
.rb{rotate:-90deg;transition:translate .32s cubic-bezier(.22,1,.36,1),rotate .4s cubic-bezier(.22,1,.36,1),scale .32s cubic-bezier(.22,1,.36,1),opacity .18s ease,visibility .32s,background-color .18s ease,border-color .18s ease,color .18s ease}
.hud.arc .rb{transition:--ca .36s cubic-bezier(.22,1,.36,1),--cr .36s cubic-bezier(.22,1,.36,1),rotate .4s cubic-bezier(.22,1,.36,1),scale .32s cubic-bezier(.22,1,.36,1),opacity .18s ease,visibility .32s,background-color .18s ease,border-color .18s ease,color .18s ease}
.hud.rad-open .rb{rotate:0deg}
.hud .rb.settle{background:linear-gradient(180deg,rgba(255,255,255,.1),rgba(255,255,255,0) 60%),color-mix(in srgb,var(--ac) 22%,rgba(14,19,28,.94));border-color:color-mix(in srgb,var(--ac) 70%,transparent);color:var(--ac)}
.hud .rb.on.settle{color:#4ade80;border-color:rgba(74,222,128,.7);background:linear-gradient(180deg,rgba(255,255,255,.1),rgba(255,255,255,0) 60%),rgba(34,197,94,.3)}
.hud.rad-open .rb.settle{scale:1.1;transition-delay:0s}
.cap{display:flex;align-items:flex-start;gap:6px;padding-bottom:9px;translate:18px 0}
.cap.show{translate:0 0}
.capi{display:flex;flex:none;margin-top:1px}
.capi:empty{display:none}
.capi svg{width:13px;height:13px;fill:none;stroke:var(--cc,#ef4444);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.capbar{position:absolute;left:8px;right:8px;bottom:3px;height:2px;border-radius:1px;background:var(--cc,#fbbf24);opacity:.75;transform-origin:left center}
.hud[data-skin=carbon]::after{content:'';position:absolute;inset:5px;pointer-events:none;opacity:.45;
  background:linear-gradient(#fbbf24,#fbbf24) top left/7px 1px no-repeat,linear-gradient(#fbbf24,#fbbf24) top left/1px 7px no-repeat,
  linear-gradient(#fbbf24,#fbbf24) top right/7px 1px no-repeat,linear-gradient(#fbbf24,#fbbf24) top right/1px 7px no-repeat,
  linear-gradient(#fbbf24,#fbbf24) bottom left/7px 1px no-repeat,linear-gradient(#fbbf24,#fbbf24) bottom left/1px 7px no-repeat,
  linear-gradient(#fbbf24,#fbbf24) bottom right/7px 1px no-repeat,linear-gradient(#fbbf24,#fbbf24) bottom right/1px 7px no-repeat}
.hud.orb .hdr::before{content:'';position:absolute;inset:0;border-radius:50%;pointer-events:none}
.hud.orb[data-skin=liquid] .hdr::before{background:radial-gradient(circle at 35% 25%,rgba(125,211,252,.22),transparent 60%)}
.hud.orb[data-skin=carbon] .hdr::before{background:radial-gradient(circle at 50% 40%,rgba(251,191,36,.14),transparent 62%)}
.hud.orb[data-skin=minimal] .hdr::before{background:radial-gradient(circle at 50% 50%,rgba(148,163,184,.12),transparent 65%)}

@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;

const css = (el, styles) => Object.assign(el.style, styles);

// Radius a circle centred at (x, y) needs to fully cover a w x h box whose corner is the origin
const coverRadius = (x, y, w, h) => Math.ceil(Math.hypot(Math.max(x, w - x), Math.max(y, h - y))) + 8;

// Tiny element factory: h('button', 'cls', { tip: '...' })
function h(tag, cls, props) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  const { tip, ...rest } = props || {};
  if (tip) e.dataset.tip = tip;
  return Object.assign(e, rest);
}

// --- Storage (chrome.storage.local) ---
// The bot's on/off state stays in local storage (per browser). Every other setting syncs across Chrome profiles.
const LOCAL_ONLY = ['enabled'];
let syncPending = {}, syncTimer = null;

function saveSettings(patch) {
  Object.assign(settings, patch);
  try {
    const localPatch = {}, syncPatch = {};
    for (const [k, v] of Object.entries(patch)) (LOCAL_ONLY.includes(k) ? localPatch : syncPatch)[k] = v;
    if (Object.keys(localPatch).length) chrome.storage.local.set(localPatch);
    // batch rapid changes (slider flicks) into one sync write: sync allows only ~120 writes per minute
    Object.assign(syncPending, syncPatch);
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      const out = syncPending;
      syncPending = {};
      try { chrome.storage.sync.set(out); } catch (err) { console.warn('[AutoQueue] Could not sync settings:', err.message); }
    }, 300);
  } catch (err) {
    console.warn('[AutoQueue] Could not save settings:', err.message);
  }
}

function loadSettings(callback) {
  try {
    chrome.storage.local.get(null, (local) => {
      chrome.storage.sync.get(null, (synced) => {
        // local is read first so existing users keep their settings; anything already synced wins
        const pick = (src) => Object.fromEntries(Object.keys(DEFAULTS).filter((k) => !LOCAL_ONLY.includes(k) && k in src).map((k) => [k, src[k]]));
        settings = { ...DEFAULTS, ...pick(local), ...pick(synced), enabled: local.enabled ?? DEFAULTS.enabled };
        if (!SIZE_SCALE[settings.size]) settings.size = 'S';
        if (![0, 1, 2, 5].includes(settings.joinTimeoutMin)) settings.joinTimeoutMin = DEFAULTS.joinTimeoutMin;
        if (!SKINS.includes(settings.skin)) settings.skin = DEFAULTS.skin;
        if (!WHEEL_LAYOUTS.includes(settings.wheelLayout)) settings.wheelLayout = DEFAULTS.wheelLayout;
        if (settings.effects !== 'lite') settings.effects = 'full';
        settings.score = settings.score !== false;
        settings.readyLate = settings.readyLate === true;
        settings.welcomed = settings.welcomed === true;
        isAutoReadyEnabled = settings.autoReady;
        isBotEnabled = settings.enabled === true;
        currentStatus = isBotEnabled
          ? { text: 'STANDBY', color: STATE.standby }
          : { text: 'PAUSED', color: STATE.paused };
        callback();
      });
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

let manualSince = 0;      // when READY UP (MANUAL) started waiting on you
let slowReady = false;    // true after 20s of waiting on a manual ready-up

function mixHex(a, b, t) {
  const n = (c, i) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
  return '#' + [0, 1, 2].map((i) => Math.round(n(a, i) * (1 - t) + n(b, i) * t).toString(16).padStart(2, '0')).join('');
}

// Carbon runs muted, liquid runs a touch lighter
function skinTone(c) {
  if (!/^#[0-9a-f]{6}$/i.test(c)) return c;
  if (settings.skin === 'liquid') return mixHex(c, '#ffffff', 0.12);
  if (settings.skin === 'carbon') return mixHex(c, '#8a8a8a', 0.25);
  return c;
}

// One color drives the accent bar, dot and status text
function currentTone() {
  if (slowReady) return skinTone(STATE.off);
  if (!isBotEnabled) return skinTone(currentStatus.text === 'PAUSED' ? STATE.paused : STATE.off); // your own pause is neutral; auto-pauses (banned, left, timeout) stay red
  if (currentStatus.text === 'STANDBY') return skinTone(STATE.standbyTone);
  return skinTone(currentStatus.color);
}

function toggleBot() {
  // another tab owns Play: tapping the eye takes over here instead of stopping the bot everywhere
  if (isBotEnabled && currentStatus.text === 'ACTIVE ELSEWHERE') {
    claimOwner();
    updateHUDStatus('STANDBY');
    return;
  }
  isBotEnabled = !isBotEnabled;
  pauseReason = null;
  saveSettings({ enabled: isBotEnabled });
  if (isBotEnabled) claimOwner(); // the tab you press Start in is the one that clicks Play
  if (!isBotEnabled) joinDeadline = null;
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(isBotEnabled ? 'STANDBY' : 'PAUSED');
}

function pauseBot(reasonText, persist) {
  isBotEnabled = false;
  pauseReason = true;
  joinDeadline = null;
  if (persist) saveSettings({ enabled: false }); // a ban stays paused after refresh / Chrome restart
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(reasonText || 'PAUSED');
  if (hudApi) hudApi.shake();
  // the HUD stays open as the pill with the reason until you tap the eye (start again) or click the pill (dismiss)
  console.log(`[AutoQueue] Auto-paused: ${reasonText}`);
}

function updateHUDStatus(text) {
  if (currentStatus.text === text) return;
  currentStatus = { text, color: stateOf(text).color };
  if (hudApi) hudApi.renderStatus(true);
}

// --- Floating HUD UI ---
function createControlPanel() {
  if (!document.body || document.getElementById('aq-host')) return;

  // Clean up listeners from a previous HUD instance
  if (hudAbort) hudAbort.abort();
  hudAbort = new AbortController();
  const { signal } = hudAbort;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Reduced transparency or more contrast = the Lite look automatically (no blur, grain), whatever the EFFECTS row says
  const prefLite = window.matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more)');
  let busy = false; // Ready Up / Game Found modal open: no backdrop blur over the site's animating modal
  const lowFx = () => settings.effects === 'lite' || prefLite.matches || busy;

  // Shadow DOM host: isolates the HUD from the site's CSS
  const host = h('div');
  host.id = 'aq-host';
  host.style.all = 'initial';
  // The host also acts as an invisible spacer at the very end of the page, so when you scroll to the bottom
  // the last page content (footers, buttons, text) can sit clear above the HUD instead of behind it
  host.style.display = 'block';
  host.style.height = '96px';
  host.style.width = '1px';
  const root = host.attachShadow({ mode: 'open' });
  const hud = h('div', 'hud');
  const tipEl = h('div', 'tip');
  const undoEl = h('div', 'undo');
  const undoBtn = h('button', '', { textContent: 'UNDO' });
  const undoDrain = h('span', 'udrain');
  undoEl.append(h('span', '', { textContent: 'Settings reset' }), undoBtn, undoDrain);
  const capEl = h('div', 'cap');
  const capIcon = h('span', 'capi'), capText = h('span'), capBar = h('i', 'capbar');
  capBar.hidden = true;
  capEl.append(capIcon, capText, capBar);
  const veil = h('div', 'veil'); // soft vignette behind the open wheel
  root.append(h('style', '', { textContent: HUD_CSS }), veil, hud, tipEl, undoEl, capEl);

  // Caption above the HUD: why the bot auto-paused (stays until you resume or tap it away), or a short notice
  let tempCap = '', tempCapTimer = null;
  const autoPaused = () => !!pauseReason && !isBotEnabled && /\(PAUSED\)$/.test(currentStatus.text);
  function showTempCap(text, ms = 5000) {
    tempCap = text;
    clearTimeout(tempCapTimer);
    tempCapTimer = setTimeout(() => { tempCap = ''; placeCap(); }, ms);
    placeCap();
    capBar.getAnimations().forEach((a) => a.cancel());
    if (!reduceMotion) capBar.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: ms, easing: 'linear', fill: 'forwards' }); // time left before it goes away
  }
  function placeCap() {
    const bad = autoPaused();
    const text = radialOpen ? '' : bad ? `${stateOf(currentStatus.text).sub} \u00b7 tap the eye to resume` : tempCap;
    if (!text) { capEl.classList.remove('show'); return; }
    if (capText.textContent !== text) capText.textContent = text;
    const iconName = bad && currentStatus.text === 'BANNED (PAUSED)' ? 'lock' : 'warn';
    if (capIcon.dataset.n !== iconName) { capIcon.dataset.n = iconName; capIcon.innerHTML = svgIcon(ICONS[iconName]); }
    capBar.hidden = bad; // only a short notice counts down; an auto-pause caption stays
    capEl.style.setProperty('--cc', bad ? STATE.off : '#fbbf24');
    const r = hud.getBoundingClientRect(), w = capEl.offsetWidth, ht = capEl.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const left = Math.min(Math.max(8, r.right - w), Math.max(8, vw - w - 8));
    const top = r.top - ht - 10 >= 8 ? r.top - ht - 10 : r.bottom + 10;
    css(capEl, { left: `${left}px`, top: `${top}px` });
    capEl.classList.add('show');
  }
  capEl.addEventListener('click', () => {
    if (autoPaused()) { pauseReason = null; renderToggleState(); sleep(); }
    else { tempCap = ''; placeCap(); }
  });

  // --- Positioning ---
  let lift = 0; // px the HUD is nudged up to clear site UI
  let panelR = 0; // width of a big site panel on the right edge (the HUD slides out of its way)
  let panelElR = null; // the panel element itself, so its edge can be followed every frame
  let following = false, trackRaf = 0, trackUntil = 0, scanTick = 0, rawR = 0, trackStart = 0;

  const setTone = (t) => { hud.style.setProperty('--tone', t); };

  function applyAnchor() {
    hud.classList.toggle('glide', !following);
    css(hud, {
      top: 'auto',
      left: 'auto',
      bottom: `${DOCK_PAD.bottom + lift}px`,
      right: `${edgeR(panelR)}px`,
      transformOrigin: 'bottom right'
    });
    hud.style.setProperty('--sx', '-8px');
  }

  function applySkin() {
    hud.dataset.skin = settings.skin;
    tipEl.dataset.skin = settings.skin;
    setTone(currentTone());
    senseBackdrop(true);
    fitWidth();
  }

  function applyEffects() {
    hud.classList.toggle('lite', lowFx());
    senseBackdrop(true);
  }

  // Backdrop-aware glass: reads how light or dark the page is behind the HUD (computed styles, no canvas) and sets the Liquid tint + text scrim
  // (data-bd = dark / mid / light, with a little hysteresis). Only the brightness matters: the page's colours never tint the glass.
  let bdLevel = '', bdAt = 0, scrollAt = 0, scrollT = 0;
  function colorUnder(x, y) {
    let r = 255, g = 255, b = 255; // the canvas is white until a layer says otherwise
    const stack = document.elementsFromPoint(x, y);
    for (let i = stack.length - 1; i >= 0; i--) { // bottom layer first
      if (stack[i] === host) continue;
      const c = getComputedStyle(stack[i]).backgroundColor;
      if (!c.startsWith('rgb')) continue;
      const m = c.match(/[\d.]+/g);
      const a = m.length > 3 ? +m[3] : 1;
      if (!a) continue;
      r += (m[0] - r) * a; g += (m[1] - g) * a; b += (m[2] - b) * a;
    }
    return [r, g, b];
  }
  const lumOf = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  function senseBackdrop(force) {
    const now = performance.now();
    if (!hud.isConnected || (!force && (now - bdAt < 1200 || now - scrollAt < 250))) return;
    bdAt = now;
    let next = '';
    if (settings.skin === 'liquid' && !hud.classList.contains('lite')) {
      const r = hud.getBoundingClientRect();
      const at = (fx, fy) => colorUnder(r.left + r.width * fx, r.top + r.height * fy);
      const mid = [[0.2, 0.5], [0.5, 0.5], [0.8, 0.5], [0.5, 0.85]].map(([fx, fy]) => at(fx, fy));
      const L = mid.reduce((sum, c) => sum + lumOf(c), 0) / mid.length;
      next = L > 0.62 || (bdLevel === 'light' && L > 0.57) ? 'light'
        : L < 0.35 || (bdLevel === 'dark' && L < 0.4) ? 'dark' : 'mid';
    }
    if (next !== bdLevel) {
      bdLevel = next;
      if (next) hud.dataset.bd = next; else delete hud.dataset.bd;
    }
  }

  let lastScale = 0, scaleTimer = null;
  function applySize() {
    lastScale = hudScale();
    hud.style.transform = `scale(${lastScale})`;
    if (radialOpen) keepWheel(); // the HUD just grew / shrank under an open wheel: lay it out again instead of letting it fold away
  }
  // After a size change (or Reset) the eye moves and the old wheel layout is stale: keep the wheel open and rebuild it once the HUD has settled
  let wheelKeep = 0, relayoutTimer = null;
  function keepWheel() {
    wheelKeep = Date.now() + 2500;
    clearTimeout(relayoutTimer);
    relayoutTimer = setTimeout(() => {
      if (!radialOpen) return;
      closeSub();
      layoutWheel();
      refreshRadial();
    }, 480);
  }

  // --- The wheel folds away on its own shortly after the cursor leaves ---
  let hovering = false;
  hud.addEventListener('mouseenter', () => { hovering = true; });
hud.addEventListener('mouseleave', () => {
  hovering = false;
});

  // Liquid glass: while the cursor is over the HUD, the highlight leans toward it; away from the HUD nothing moves
  let specRaf = 0, specEv = null;
  hud.addEventListener('pointermove', (e) => {
    if (!PROPS_OK || reduceMotion || settings.skin !== 'liquid' || hud.classList.contains('lite')) return;
    specEv = e;
    if (specRaf) return;
    specRaf = requestAnimationFrame(() => {
      specRaf = 0;
      const r = hud.getBoundingClientRect();
      if (!specEv || !r.width || !r.height) return;
      const px = Math.min(100, Math.max(0, ((specEv.clientX - r.left) / r.width) * 100));
      const py = Math.min(100, Math.max(0, ((specEv.clientY - r.top) / r.height) * 100));
      hud.style.setProperty('--hx', `${(18 + (px - 18) * 0.45).toFixed(1)}%`);
      hud.style.setProperty('--hy', `${(-12 + (py + 12) * 0.3).toFixed(1)}%`);
    });
  }, { signal });
  hud.addEventListener('pointerleave', () => { hud.style.removeProperty('--hx'); hud.style.removeProperty('--hy'); }, { signal });

  // --- Styled instant tooltips (any element with data-tip) ---
  let tipTimer = null;
  let tipTarget = null;
  let warm = false;
  let warmTimer = null;

  function hideTip() {
    clearTimeout(tipTimer);
    tipTarget = null;
    tipEl.classList.remove('show');
    clearTimeout(warmTimer);
    warmTimer = setTimeout(() => { warm = false; }, 500);
  }

  let flashTimer = null;
  function flashTip(el, text, ms = 1400, icon) { clearTimeout(flashTimer); showTip(el, text, icon); flashTimer = setTimeout(hideTip, ms); }

  function showTip(t, text = t.dataset.tip, icon) {
    clearTimeout(warmTimer);
    warm = true;
    css(tipEl, { left: '0px', top: '0px' });
    tipEl.textContent = text;
    if (icon && ICONS[icon]) tipEl.insertAdjacentHTML('afterbegin', svgIcon(ICONS[icon]));
    const vw = window.innerWidth;
    const r = t.getBoundingClientRect();
    const tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
    const textRow = radialOpen && wheel && wheel.lay === 'tokens';
    if (radialOpen && wheel && !textRow && t.closest('.rb, .sb')) {
      // wheel tooltip: sits out past the option ring, in the direction of the icon, so it never covers the icons or their options
      const dx = r.left + r.width / 2 - wheel.ec.x, dy = r.top + r.height / 2 - wheel.ec.y, len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len;
      const near = t.closest('.rb') && subIdx < 0; // plain icon: sit just past its value label instead of out past the option ring
      const dist = (near ? WHEEL_R1 + 52 : WHEEL_R2 * wheel.k + 24) + Math.abs(ux) * tw / 2 + Math.abs(uy) * th / 2;
      const vh = window.innerHeight;
      const fx = Math.min(Math.max(8, wheel.ec.x + ux * dist - tw / 2), Math.max(8, vw - tw - 8));
      const fy = Math.min(Math.max(8, wheel.ec.y + uy * dist - th / 2), Math.max(8, vh - th - 8));
      tipEl.classList.remove('below');
      tipEl.classList.add('free');
      css(tipEl, { left: `${fx}px`, top: `${fy}px` });
      tipEl.classList.add('show');
      return;
    }
    tipEl.classList.remove('free');
    const left = Math.min(Math.max(8, r.left + r.width / 2 - tw / 2), Math.max(8, vw - tw - 8));
    const above = textRow ? !wheel.below : r.top - th - 8 >= 8; // text row: on the side away from the HUD
    const top = above ? Math.max(8, r.top - th - 8) : r.bottom + 8;
    tipEl.classList.toggle('below', !above);
    tipEl.style.setProperty('--ax', `${r.left + r.width / 2 - left}px`);
    css(tipEl, { left: `${left}px`, top: `${top}px` });
    tipEl.classList.add('show');
  }

  hud.addEventListener('mouseover', (e) => {
    const t = e.target.closest('[data-tip]');
    if (t === tipTarget) return;
    hideTip();
    if (!t) return;
    if (radialOpen && wheel && wheel.lay === 'tokens' && subIdx >= 0 && t.closest('.rb')) return; // the choices sit where this tip would go
    if (radialOpen && wheel && wheel.lay === 'tokens' && subIdx >= 0 && t.closest('.rb')) return; // the choices sit where this tip would go
    if (radialOpen && !t.closest('.sb') && !(wheel && wheel.lay === 'tokens')) return; // while the wheel is open only the option tips show (the icons use the readout; the text row has none, so it keeps its tips)
    tipTarget = t;
    tipTimer = setTimeout(() => showTip(t), warm ? 0 : 300);
  });
  hud.addEventListener('mouseleave', hideTip);
  hud.addEventListener('mousedown', hideTip);
  // keyboard parity: tabbing onto a wheel icon shows the same tooltip hovering it would
  hud.addEventListener('focusin', (e) => {
    const t = e.target.closest('.rb, .sb');
    if (!t || !radialOpen || !t.matches(':focus-visible')) return;
    hideTip();
    if (t.matches('.rb')) { setReadout(radBtns.indexOf(t)); return; }
    tipTarget = t;
    showTip(t);
  });
  hud.addEventListener('focusout', () => { hideTip(); if (typeof setReadout === 'function') setReadout(-1); });

  function makeStatusIcon(size) {
    const el = h('span');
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
        } else {
          css(el, { border: 'none', borderRadius: '0', backgroundColor: 'transparent' });
          el.innerText = glyph === 'spin' ? '…' : glyph;
        }
      }
    };
  }

  function hudWidth() {
    if (hud.classList.contains('orb')) return 58; // ring 40 + padding 16 + border 2 = a perfect circle
    // the wider of the ring and the label
    const iconW = statusIcon.el.offsetWidth > 0 ? statusIcon.el.offsetWidth + 6 : 0;
    const lab = iconW + statusText.scrollWidth;
    const mk = [...meta.children].filter((c) => c.offsetWidth > 0);
    const mw = mk.reduce((sum, c) => sum + c.offsetWidth, 0) + Math.max(0, mk.length - 1) * 6;
    // frameless label: its own width + the HUD's 1px border each side; never narrower than the ring and its outer arc
    return Math.max(72, Math.ceil(Math.max(lab, mw) + 2));
  }

  function fitWidth(instant) {
    if (!hud.isConnected) return;
    if (instant) hud.style.transition = 'none';
    hud.style.width = collapsed() ? `${hudWidth()}px` : '';
    if (instant) { void hud.offsetWidth; hud.style.transition = ''; }
  }

  // Orb: paused + collapsed (and not just auto-paused) = just the ring
  const wantOrb = () => collapsed() && !isBotEnabled && !pauseReason;
  function syncOrb() {
    const want = wantOrb();
    if (want === hud.classList.contains('orb')) return;
    hud.classList.toggle('orb', want); // the width and the eye size spring between orb and capsule
    fitWidth();
  }

  // --- Header: the eye + status ---
  const header = h('div', 'hdr');

  const RING_TIP = 'Tap: start / stop · Hold: settings';
  const ring = h('span', 'ring', { tip: RING_TIP });
  let tipSummary = ''; // the current settings, one glance, under the eye's own hint
  const ringTip = () => RING_TIP + tipSummary;
  // Keyboard: the eye is a focusable button. Tab to it, Enter or Space starts / stops, Shift+Enter opens the quick-settings ring
  ring.tabIndex = 0;
  ring.setAttribute('role', 'button');
  ring.setAttribute('aria-label', 'Queue bot');
  ring.addEventListener('keydown', (e) => {
    if (e.target !== ring || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); if (radialOpen) closeRadial(); else openRadial(); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleBot(); learn('tap'); }
  });
  let longPressed = false, pressTimer = null, pressAt = null, radialOpen = false, radBtns = null;
  let wheelHeld = false; // true from the moment a hold opens the quick-settings ring until you let go (weapon wheel)
  let holdAnim = null, arcAnim = null, holdFx = null;
  const cancelPress = () => {
    hud.classList.remove('press');
    clearTimeout(pressTimer);
    clearTimeout(holdFx);
    pressAt = null;
    if (holdAnim) { holdAnim.cancel(); holdAnim = null; }
    if (arcAnim) { arcAnim.cancel(); arcAnim = null; }
  };
  ring.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.rb, .sb')) return;
    pressAt = { x: e.clientX, y: e.clientY };
    tickWave(e);
    hud.classList.add('press');
    // a tap shows nothing: the hold feedback (eye presses in, thin arc fills) only starts once it is clearly a hold
    holdFx = setTimeout(() => {
      if (!pressAt) return;
      if (!reduceMotion) holdAnim = ring.animate([{ scale: 1 }, { scale: 0.88 }], { duration: 280, easing: 'ease-out', fill: 'forwards' });
      if (!reduceMotion && holdArc) arcAnim = holdArc.animate([{ strokeDashoffset: 100, opacity: 1, stroke: currentTone() }, { strokeDashoffset: 0, opacity: 1, stroke: '#ffffff' }], { duration: 280, easing: 'linear', fill: 'forwards' });
    }, 200);
    pressTimer = setTimeout(() => {
      longPressed = true;
      wheelHeld = true;
      hud.classList.add('aiming');
      if (holdAnim) { holdAnim.cancel(); holdAnim = null; }
      if (arcAnim) { arcAnim.cancel(); arcAnim = null; }
      if (!reduceMotion) ring.animate([{ scale: 0.88 }, { scale: 1 }], { duration: 320, easing: SPRING });
      openRadial();
    }, 480);
  });
  ring.addEventListener('pointerup', cancelPress);
  ring.addEventListener('pointerleave', cancelPress);
  // hover magnet: the dial leans 1-2px toward the cursor
  ring.addEventListener('pointermove', (e) => {
    if (reduceMotion || radialOpen || e.target.closest('.rb, .sb')) return;
    const q = ring.getBoundingClientRect();
    const c = (v) => Math.max(-2, Math.min(2, v * 0.08));
    ring.style.translate = `${c(e.clientX - (q.left + q.width / 2))}px ${c(e.clientY - (q.top + q.height / 2))}px`;
  });
  ring.addEventListener('pointerleave', () => { ring.style.translate = ''; });
  // hovering the paused orb wakes the dial: the ticks light up one after another
  let wakeAt = 0;
  ring.addEventListener('pointerenter', () => {
    if (!hud.classList.contains('orb') || reduceMotion || radialOpen) return;
    const t = performance.now();
    if (t - wakeAt < 1200) return;
    wakeAt = t;
    sweep(STATE.boot);
  }, { signal });
  ring.addEventListener('pointermove', (e) => {
    if (pressAt && Math.hypot(e.clientX - pressAt.x, e.clientY - pressAt.y) > 5) cancelPress();
  });
  ring.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target.closest('.rb, .sb')) return;           // radial buttons handle themselves
    if (longPressed) { longPressed = false; return; }  // the click that ends a long-press
    if (radialOpen) { closeRadial(); return; }
    if (!reduceMotion) ring.animate([{ scale: 1 }, { scale: '1.15 0.8', offset: 0.3 }, { scale: 1 }], { duration: 320, easing: SPRING });
    toggleBot();
    learn('tap');
  });
  const tickMarks = Array.from({ length: TICKS }, (_, i) => `<line class="tick" x1="14" y1="1.5" x2="14" y2="4.5" transform="rotate(${i * (360 / TICKS)} 14 14)"/>`).join('');
  ring.innerHTML = `<svg viewBox="0 0 28 28" aria-hidden="true"><defs><linearGradient id="aq-bev" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".45"/><stop offset=".55" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".4"/></linearGradient></defs><g class="dial">${tickMarks}</g><circle class="bevel" cx="14" cy="14" r="9"/><circle class="tmo" cx="14" cy="14" r="15.6" pathLength="100" transform="rotate(-90 14 14)"/><circle class="halo" cx="14" cy="14" r="6.5"/><circle class="holdarc" cx="14" cy="14" r="8.4" pathLength="100" transform="rotate(-90 14 14)"/><circle class="ping" cx="14" cy="14" r="4"/><g class="lid"><g class="xh"><circle cx="14" cy="14" r="5.4"/><path d="M14 6.6v3.6M14 17.8v3.6M6.6 14h3.6M17.8 14h3.6"/></g><g class="pgroup"><circle class="pupil" cx="14" cy="14" r="1.2"/></g></g><g class="lock"><rect x="10.6" y="13.2" width="6.8" height="5.2" rx="1.2"/><path d="M11.9 13.2v-1.6a2.1 2.1 0 0 1 4.2 0v1.6"/></g><text class="count" x="14" y="14"></text><text class="count" x="14" y="14"></text></svg>`;
  const rad = h('div', 'rad');
  ring.append(rad);
  // wheel track (a faint arc under the icons) and aim ray (eye -> cursor while you hold)
  const trackSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  trackSvg.setAttribute('class', 'track');
  const trackPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  trackPath.setAttribute('pathLength', '100');
  const mkTrack = (cls) => {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('class', cls);
    p.setAttribute('pathLength', '100');
    p.style.opacity = '0';
    return p;
  };
  const trackDiv = mkTrack('div'); // thin divider between the bot settings and the look settings
  const trackConn = mkTrack('conn'); // rail linking an icon to its options
  trackConn.style.strokeDashoffset = '100';
  trackSvg.append(trackPath, trackDiv, trackConn);
  const ray = h('div', 'ray');
  // text row (tokens layout): frosted rail behind the tokens, hairline dividers and the gliding accent underline
  const trail = h('div', 'trail');
  const tokUl = h('div', 'tul');
  trail.append(tokUl);
  rad.append(trail, trackSvg, ray);
  const ticks = [...ring.querySelectorAll('.tick')];
  const pulseDot = ring.querySelector('.pupil');
  const pupilGroup = ring.querySelector('.pgroup');
  const ringPing = ring.querySelector('.ping');
  const holdArc = ring.querySelector('.holdarc');
  const lidEl = ring.querySelector('.lid');
  const haloEl = ring.querySelector('.halo');
  const countEl = ring.querySelector('.count');
  const xhEl = ring.querySelector('.xh');
  const tmoEl = ring.querySelector('.tmo');

  const statusWrap = h('div', 'status');
  const statusIcon = makeStatusIcon(12);
  const txt = h('div', 'txt');
  const statusText = h('span', 'stext');
  const statusSub = h('span', 'ssub');
  txt.append(statusText, statusSub);
  statusWrap.append(statusIcon.el, txt);
  // an auto-pause keeps the pill open; clicking the pill dismisses it (the bot stays stopped)
  statusWrap.addEventListener('click', (e) => {
    if (!pauseReason || isBotEnabled) return;
    e.stopPropagation();
    if (!reduceMotion) chip.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-16px) scale(.6)' }], { duration: 170, easing: 'ease-in' }); // the label folds up into the ring
    pauseReason = null;
    renderToggleState();
    sleep();
  });

  // Right-click the eye to open / close the wheel
  header.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (radialOpen) closeRadial(); else openRadial();
  });
  // Middle-click anywhere on the HUD toggles Auto-Ready
  hud.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  hud.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    toggleAutoReady(true);
    learn('mid');
  });

  const arTag = h('span', 'hx tag', { innerText: 'AUTO', tip: 'Auto-Ready is ON: the bot clicks Ready Up for you' });
  const hdrTimer = h('span', 'hx num');

  const meta = h('div', 'meta');
  meta.append(arTag, hdrTimer);
  const chip = h('div', 'chip'); // collapsed: the small label chip under the ring (display:contents when the HUD is open)
  chip.append(statusWrap, meta);
  header.append(ring, chip);

  // --- Crosshair: the dot follows the cursor ---
  let eyeAt = 0, eyeRect = null, eyeRectAt = 0, eyeX = 0, eyeY = 0, recentreTimer = null, glanceUntil = 0;
  const scripted = () => /^(scan|away)$/.test(hud.dataset.eye);
  const gazing = () => isBotEnabled && !reduceMotion && currentStatus.text === 'READY UP (MANUAL)';

  // Point the dot at (x, y); the crosshair drifts a little less, for depth
  function aim(x, y, r) {
    const dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2);
    const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 160);
    const px = Math.round((dx / d) * 2.4 * k * 4) / 4, py = Math.round((dy / d) * 1.1 * k * 4) / 4;
    if (px === eyeX && py === eyeY) return;
    ring.classList.remove('slow');
    eyeX = px; eyeY = py;
    pupilGroup.style.transform = `translate(${px}px, ${py}px)`;
    lidEl.style.translate = `${px * 0.3}px ${py * 0.3}px`;
    haloEl.style.translate = `${-px * 0.25}px ${-py * 0.25}px`;
  }

  function resetEye() {
    pupilGroup.style.transform = '';
    lidEl.style.translate = '';
    haloEl.style.translate = '';
    eyeX = eyeY = 0;
  }

  // Slow re-centre: once the cursor stops, the pupil glides back to the middle
  function recentre() {
    if (scripted() || gazing() || Date.now() < glanceUntil || (eyeX === 0 && eyeY === 0)) return;
    ring.classList.add('slow');
    resetEye();
  }

  window.addEventListener('pointermove', (e) => {
    if (reduceMotion || !isBotEnabled || scripted() || gazing() || Date.now() < glanceUntil || e.timeStamp - eyeAt < 40) return;
    eyeAt = e.timeStamp;
    if (!eyeRect || e.timeStamp - eyeRectAt > 400) { eyeRect = ring.getBoundingClientRect(); eyeRectAt = e.timeStamp; }
    aim(e.clientX, e.clientY, eyeRect);
    clearTimeout(recentreTimer);
    recentreTimer = setTimeout(recentre, 1600);
  }, { signal });

  // READY UP (MANUAL): the pupil looks at the site's real Ready Up button
  let gazeOn = false;
  function syncGaze() {
    const on = gazing();
    if (on && !gazeOn) {
      const look = () => {
        const b = findReadyButton();
        if (!b) return;
        const q = b.getBoundingClientRect();
        aim(q.left + q.width / 2, q.top + q.height / 2, ring.getBoundingClientRect());
      };
      look();
      gazeOn = true;
    } else if (!on && gazeOn) {
      gazeOn = false;
      resetEye();
    }
  }

  // Pupil swells with a flash of white when Ready Up shows / is clicked
  function dilate() {
    if (reduceMotion) return;
    pulseDot.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.8)', fill: '#fff', offset: 0.3 }, { transform: 'scale(1)' }],
      { duration: 520, easing: 'ease-out', composite: 'add' }
    );
  }

  function lockOn() {
  if (reduceMotion) return;
  xhEl.animate([{ scale: 1.5, rotate: '-45deg', opacity: 0.3 }, { scale: 0.8, rotate: '0deg', offset: 0.6 }, { scale: 1, opacity: 1 }], { duration: 420, easing: 'ease-out' });
}

  // --- Hotkey: Alt+Q ---
  function hotkey(e) {
    if (e.repeat) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyQ') {
      e.preventDefault();
      toggleBot();
    }
  }
  window.addEventListener('keydown', hotkey, { signal });
  prefLite.addEventListener('change', () => { applyEffects(); }, { signal });

  // --- Body: only the first-run welcome card lives here; after that the HUD is just the eye ---
  const body = h('div', 'body');
  const bin = h('div', 'bin');
  body.appendChild(bin);

  function applyMinimized(instant) {
    hud.classList.toggle('min', collapsed());
    syncOrb();
    fitWidth(instant);
  }

  function setAutoReady(v) {
    isAutoReadyEnabled = v;
    saveSettings({ autoReady: v });
    renderReadyState();
    refreshRadial();
  }
  function toggleAutoReady(flash) {
    setAutoReady(!isAutoReadyEnabled);
    if (flash) {
      flashTip(ring, `Auto-Ready ${isAutoReadyEnabled ? 'ON' : 'OFF'}`, 1400, 'check');
      if (!reduceMotion) xhEl.animate([{ scale: 1 }, { scale: 0.6, offset: 0.35 }, { scale: 1.08, offset: 0.7 }, { scale: 1 }], { duration: 340, easing: 'ease-out' });
    }
  }

  // First-run welcome card: it closes by itself once you have tapped the eye and opened the wheel (or tap GOT IT)
  const welcome = h('div', 'welcome');
  welcome.append(h('div', 'shead', { textContent: 'WELCOME' }));
  const welcomeLines = {};
  [['tap', 'tap', '<b>Tap</b> the eye to start / stop'],
    ['hold', 'hold', '<b>Hold</b> it (or right-click) to open the wheel: one tap changes Ready, Timeout or Score; Skin and Size open a small choice ring'],
    ['mid', 'mouse', '<b>Middle-click</b> toggles Auto-Ready']].forEach(([key, icon, html]) => {
    const line = h('div', 'wl');
    line.append(h('span', 'wi', { innerHTML: svgIcon(ICONS[icon]) }), h('span', '', { innerHTML: html }));
    welcome.append(line);
    welcomeLines[key] = line;
  });
  const welcomeLearned = new Set();
  let welcomeTimer = null;
  function finishWelcome() {
    clearTimeout(welcomeTimer);
    if (settings.welcomed) return;
    if (radialOpen) { welcomeTimer = setTimeout(finishWelcome, 600); return; } // let the wheel fold away first
    const done = () => {
      saveSettings({ welcomed: true });
      welcome.hidden = true;
      applyMinimized();
    };
    if (reduceMotion || welcome.hidden) return done();
    welcome.style.transformOrigin = '50% 0';
    welcome.animate([{ transform: 'none', opacity: 1 }, { transform: 'scale(0.15)', opacity: 0 }], { duration: 280, easing: 'ease-in', fill: 'forwards' }).onfinish = done;
  }
  function learn(key) {
    if (settings.welcomed || welcomeLearned.has(key)) return;
    welcomeLearned.add(key);
    welcomeLines[key].classList.add('done');
    if (welcomeLearned.has('tap') && welcomeLearned.has('hold')) {
      clearTimeout(welcomeTimer);
      welcomeTimer = setTimeout(finishWelcome, 1600);
    }
  }
  const welcomeActs = h('div', 'acts');
  const welcomeBtn = h('button', 'reset pop', { textContent: 'GOT IT' });
  welcomeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    finishWelcome();
  });
  welcomeActs.append(welcomeBtn);
  welcome.append(welcomeActs);
  welcome.hidden = settings.welcomed;

  function shake() {
    if (reduceMotion) return;
    hud.animate([{ translate: '0px' }, { translate: '-6px' }, { translate: '5px' }, { translate: '-3px' }, { translate: '2px' }, { translate: '0px' }], { duration: 380, easing: 'ease-out' });
  }

  // A round was scored: one gold pass of light around the ring plus a ping from the eye
  function scored(el) {
    sweep(STATE.score);
    if (!reduceMotion) ringPing.animate([{ transform: 'scale(1)', opacity: 0.8 }, { transform: 'scale(3)', opacity: 0 }], { duration: 650, easing: 'ease-out' });
    // glance: the pupil snaps to the header score for a second, then glides back
    if (el && !reduceMotion && !scripted() && !gazing()) {
      const q = el.getBoundingClientRect();
      glanceUntil = Date.now() + 1000;
      aim(q.left + q.width / 2, q.top + q.height / 2, ring.getBoundingClientRect());
      clearTimeout(recentreTimer);
      recentreTimer = setTimeout(recentre, 1020);
    }
  }

  // Manual ready-up: the HUD hops gently every 2s until you click Ready Up
  let nudged = false;
  function hop() {
    hud.animate([{ translate: '0 0' }, { translate: '0 -7px' }, { translate: '0 0' }, { translate: '0 -3px' }, { translate: '0 0' }], { duration: 650, easing: 'ease-out' });
  }
  function syncNudge() {
    // one gentle hop when the manual Ready Up starts, no repeating timer
    const on = currentStatus.text === 'READY UP (MANUAL)' && !reduceMotion;
    if (on && !nudged) { hop(); nudged = true; }
    else if (!on && nudged) { nudged = false; }
  }

  // Plain-English second line under the status
  function renderSub() {
    let s = stateOf(currentStatus.text).sub;
    if (typeof s === 'function') s = s();
    if (statusSub.textContent && statusSub.textContent !== s && !reduceMotion) statusSub.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
    statusSub.textContent = s;
    statusWrap.dataset.tip = `${currentStatus.text} \u00b7 ${statusSub.textContent}${pauseReason && !isBotEnabled ? ' \u00b7 Click to dismiss' : ''}`; // the plain-English line is the pill's tooltip
    // once the pill is dismissed the orb hides the status text: the eye's own tooltip keeps the reason
    ring.dataset.tip = /\(PAUSED\)$/.test(currentStatus.text) ? `${currentStatus.text} \u00b7 ${statusSub.textContent} \u00b7 Tap to start again` : ringTip();
  }

  // The eye's face for the current state
  function eyeState() {
    return isBotEnabled ? stateOf(currentStatus.text).eye : 'idle';
  }

  function renderStatus(flash) {
    if (currentStatus.text !== 'READY UP (MANUAL)') { manualSince = 0; slowReady = false; }
    else if (!manualSince) manualSince = Date.now();
    const tone = currentTone();
    const st = stateOf(currentStatus.text);
    const label = st.label || currentStatus.text;
    setTone(tone);
    hud.classList.toggle('alert', !!pauseReason && !isBotEnabled);
    hud.classList.toggle('calm', currentStatus.text === 'PAUSED'); // your own pause: accent-tinted eye; auto-pauses keep their red
    hud.classList.toggle('banned', currentStatus.text === 'BANNED (PAUSED)'); // lock on the eye + slow red breath
    const eye = eyeState();
    if (hud.dataset.eye !== eye) {
      hud.dataset.eye = eye;
      if (/^(scan|away)$/.test(eye)) resetEye();
      eyeX = eyeY = 0;
    }
    syncNudge();
    syncGaze();
    if (statusText.dataset.l !== label) {
      const had = statusText.dataset.l;
      statusText.dataset.l = label;
      const dots = label.match(/^(.*?)\.{3}$/);
      const next = h('span', 'sw');
      next.textContent = dots ? dots[1] : label;
      if (dots) next.insertAdjacentHTML('beforeend', '<span class="dots"><i>.</i><i>.</i><i>.</i></span>');
      const kids = [...statusText.children];
      const prev = kids.pop();
      kids.forEach((k) => k.remove());
      statusText.append(next);
      if (prev && had && flash && !reduceMotion) {
        // the old label slides up and out while the new one slides in and types itself letter by letter
        css(prev, { position: 'absolute', left: '0', top: '0', maxWidth: '100%', overflow: 'hidden' });
        prev.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateY(-7px)', opacity: 0 }], { duration: 200, easing: 'ease-in' }).onfinish = () => prev.remove();
        next.animate([{ transform: 'translateY(7px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: 'ease-out' });
        const n = label.length;
        next.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: Math.min(420, 28 * n), easing: `steps(${n}, end)` });
      } else if (prev) prev.remove();
    }
    renderSub();
    statusIcon.set(st.glyph, tone);
    fitWidth();

    if (flash) {
      if (!reduceMotion) ringPing.animate([{ transform: 'scale(1)', opacity: 0.8 }, { transform: 'scale(3)', opacity: 0 }], { duration: 650, easing: 'ease-out' });
      if (!reduceMotion) {
        // the label swaps and types itself above; the line below draws out from the centre
        statusWrap.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: 380, delay: 90, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards', pseudoElement: '::after' }); // the line draws out from the centre
      }
      if (currentStatus.text === 'MATCH FINISHED') finishFill();
      else if (!/PAUSED|STANDBY/.test(currentStatus.text)) sweep(tone);
      if (currentStatus.text === 'IN QUEUE' && !reduceMotion) ring.animate([{ transform: 'scale(1)' }, { transform: 'scale(.72)', offset: 0.35 }, { transform: 'scale(1.1)', offset: 0.7 }, { transform: 'scale(1)' }], { duration: 480, easing: 'ease-out' });
      if (/READY UP|READIED/.test(currentStatus.text)) { dilate(); lockOn(); }
    }
    placeCap();
  }

  let wasOn = false;
  renderToggleState = function () {
    if (isBotEnabled && !wasOn) bootUp();
    else if (!isBotEnabled && wasOn) sweep(STATE.stop, true, true);
    wasOn = isBotEnabled;
    ring.setAttribute('aria-pressed', String(isBotEnabled));
    hud.classList.toggle('run', isBotEnabled);
    syncOrb();
    renderStatus(false);
  };

  function renderReadyState() {
    arTag.hidden = !isAutoReadyEnabled;
    renderSub();
    fitWidth();
  }

  // Final 10s of the join timeout: the pupil is replaced by the seconds left
  let lastCount = 0;
  function syncCount(n) {
    if (n === lastCount) return;
    const prev = lastCount;
    lastCount = n;
    hud.classList.toggle('counting', n > 0);
    hud.classList.toggle('spin', n > 0 && n <= 3); // last 3s: the crosshair spins up
    if (!n) return;
    if (prev && !reduceMotion) { // the old digit drops out while the new one slides in from above
      const old = countEl.cloneNode(true);
      countEl.after(old);
      old.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateY(5px)', opacity: 0 }], { duration: 240, easing: 'ease-in' }).onfinish = () => old.remove();
    }
    countEl.textContent = String(n);
    if (!reduceMotion) countEl.animate([{ transform: 'translateY(-5px) scale(1.5)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: 'ease-out' });
  }

  let lastTimerKey = null;
  let lastRingKey = '';
  let lastLit = 0;
  let lastHold = false; // the previous ring state was the re-queue fill (it must not "pop" like a drain when it ends)

  const popTick = (t, delay, color) => t.animate(
    [{ stroke: color, strokeWidth: TICK_W + 0.6 }, { stroke: 'rgba(255,255,255,.14)', strokeWidth: TICK_W }],
    { duration: 420, delay, easing: 'ease-out' }
  );

  // One pass of light around the ring (boot-up, ready sweep, power-down)
  // Colour only: each tick eases to the colour and back to whatever it was (no white). pulse = the whole ring at once instead of a running pass.
  function sweep(color, reverse, pulse) {
    if (reduceMotion) return;
    const glow = [{ stroke: color, strokeWidth: TICK_W + 0.8, offset: 0.35 }];
    ticks.forEach((t, i) => t.animate(glow, { duration: pulse ? 700 : 520, delay: pulse ? 0 : (reverse ? TICKS - 1 - i : i) * 22, easing: 'ease-in-out' }));
  }

  // Match finished: every tick fills green, holds a moment, then settles back
  function finishFill() {
    if (reduceMotion) return;
    const w = TICK_W + 0.6;
    const fill = [{ stroke: STATE.readied, strokeWidth: w, offset: 0.3 }, { stroke: STATE.readied, strokeWidth: w, offset: 0.75 }];
    ticks.forEach((t, i) => t.animate(fill, { duration: 1300, delay: i * 25, easing: 'ease-in-out' }));
  }

  // Tap on the dial: a small bump runs through the ticks nearest the press point
  function tickWave(e) {
    if (reduceMotion) return;
    const q = ring.getBoundingClientRect();
    const a = (Math.atan2(e.clientY - (q.top + q.height / 2), e.clientX - (q.left + q.width / 2)) * 180) / Math.PI + 90;
    const k = Math.round((((a % 360) + 360) % 360) / (360 / TICKS)) % TICKS;
    ticks.forEach((t, i) => {
      const d = Math.min(Math.abs(i - k), TICKS - Math.abs(i - k));
      t.animate([{ strokeWidth: TICK_W + 1.6, offset: 0.35 }], { duration: 380, delay: d * 28, easing: 'ease-out' });
    });
  }

  function bootUp() {
    if (reduceMotion) return;
    sweep(STATE.boot, false, true);
    hud.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
  }

  function renderTimer(force) {
    let text = null;
    let secs = null;
    let urgent = false;
    let lit = 0;
    let frac = 1;
    let arcF = null; // exact fraction for the outer arc (null = no countdown running)
    let hold = false; // the calm re-queue wait: the ring fills instead of draining and the urgent final-10s digit stays out of it
    let ready = false, readied = false; // Ready Up window: amber -> red while you wait, green once Ready Up was clicked
    if (currentStatus.text === 'REQUEUEING' && requeueUntil > Date.now()) {
      // re-queue hold: counts down the wait before Play is clicked again; the ring fills as the wait passes
      const ms = requeueUntil - Date.now();
      secs = Math.max(0, Math.ceil(ms / 1000));
      text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      lit = Math.ceil(Math.max(0, Math.min(1, 1 - ms / REQUEUE_MS)) * TICKS);
      frac = 1; // queue colour, not the join-timeout urgency colours
      hold = true;
      arcF = Math.max(0, Math.min(1, 1 - ms / REQUEUE_MS));
    } else if (readyLeft !== null) {
      // Ready Up window: the ring drains with the site's own 30s countdown, and the last 10s show as a big digit
      secs = Math.max(0, Math.ceil(readyLeft));
      text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      urgent = secs <= READY_LEFT_S;
      const f = Math.max(0, Math.min(1, readyLeft / READY_WINDOW_S));
      lit = Math.ceil(f * TICKS);
      arcF = f;
      frac = Math.round(f * 20) / 20;
      ready = true;
      readied = hasClickedReadyUp;
    } else if (joinDeadline !== null) {
      const ms = joinDeadline - Date.now();
      secs = Math.max(0, Math.ceil(ms / 1000));
      text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      urgent = secs <= 10;
      arcF = Math.max(0, Math.min(1, ms / (settings.joinTimeoutMin * 60000)));
      lit = Math.ceil(Math.max(0, Math.min(1, ms / (settings.joinTimeoutMin * 60000))) * TICKS);
      frac = Math.round(Math.max(0, Math.min(1, ms / (settings.joinTimeoutMin * 60000))) * 20) / 20;
    }
    if (arcF !== null) {
      const want = `${(arcF * 100).toFixed(1)} 100`;
      if (!tmoEl.classList.contains('on') && !reduceMotion) { // a countdown just started: the arc draws itself in
        tmoEl.style.transition = 'none';
        tmoEl.style.strokeDasharray = want;
        void tmoEl.getBoundingClientRect();
        tmoEl.style.transition = '';
        tmoEl.animate([{ strokeDasharray: '0 100' }, { strokeDasharray: want }], { duration: 550, easing: 'ease-out' });
      } else tmoEl.style.strokeDasharray = want;
    }
    tmoEl.classList.toggle('on', arcF !== null);
    const slow = manualSince > 0 && Date.now() - manualSince > 20000;
    if (slow !== slowReady) { slowReady = slow; setTone(currentTone()); }
    // (the countdown ring and digit below carry the urgency)
    const cnt = !hold && secs !== null && secs > 0 && secs <= 10 ? secs : 0;
    syncCount(cnt);
    if (cnt) countEl.style.fill = readied ? STATE.readied : mixHex(STATE.joining, STATE.off, (10 - cnt) / 9); // redder with every second
    // sky -> amber -> red as the join timeout drains
    const ringColor = readied ? STATE.readied
      : urgent ? STATE.off
      : ready ? (frac > 0.5 ? STATE.joining : mixHex(STATE.off, STATE.joining, frac / 0.5))
      : frac > 0.5 ? STATE.queue
      : frac > 0.2 ? mixHex(STATE.joining, STATE.queue, (frac - 0.2) / 0.3)
      : mixHex(STATE.off, STATE.joining, frac / 0.2);
    const ringKey = `${lit}|${ringColor}|${hold}`;
    if (ringKey !== lastRingKey) {
      lastRingKey = ringKey;
      const prevRc = ring.style.getPropertyValue('--rc') || ringColor;
      ring.style.setProperty('--rc', ringColor);
      if (!reduceMotion && lit < lastLit && !lastHold) {
        for (let i = TICKS - lastLit; i < TICKS - lit; i++) popTick(ticks[i], (i - (TICKS - lastLit)) * 15, prevRc);
      }
      lastLit = lit;
      lastHold = hold;
      ticks.forEach((t, i) => {
        const on = i >= TICKS - lit;
        t.style.stroke = on ? ringColor : '';
        t.style.strokeDasharray = on && hold ? '.9 .5' : ''; // the re-queue wait fills with dashes
        t.style.strokeLinecap = on && hold ? 'butt' : '';
        t.classList.toggle('lit', on);
        t.classList.toggle('head', on && lit < TICKS && i === TICKS - lit); // the leading edge of the drain glows
      });
    }
    if (!force && text === lastTimerKey) return;
    lastTimerKey = text;
    if (!reduceMotion && urgent && !hold && arcF !== null && hud.classList.contains('min')) tmoEl.animate([{ strokeWidth: 1.1 }, { strokeWidth: 2.4, offset: 0.3 }, { strokeWidth: 1.1 }], { duration: 420, easing: 'ease-out' }); // one small swell per second

    // the clock only shows while the join timeout or the re-queue wait is counting down
    hdrTimer.hidden = !text;
    hdrTimer.textContent = text || '';
    if (hud.classList.contains('min')) fitWidth();
    hdrTimer.style.color = ringColor;
  }

  let revealing = false;
  function skinReveal(from) {
    if (reduceMotion || revealing) return applySkin();
    const snap = (z) => {
      const cs = getComputedStyle(hud);
      const d = h('div');
      css(d, { position: 'absolute', inset: '0', zIndex: z, pointerEvents: 'none', borderRadius: 'inherit', overflow: 'hidden', backgroundImage: cs.backgroundImage, backgroundColor: cs.backgroundColor });
      hud.appendChild(d);
      return d;
    };
    revealing = true;
    const before = snap('-2');
    applySkin();
    const after = snap('-1');
    hud.style.background = 'none';
    const k = hud.getBoundingClientRect().width / hud.offsetWidth || 1;
    const p = hud.getBoundingClientRect(), g = (from || ring).getBoundingClientRect();
    const ax = (g.left + g.width / 2 - p.left) / k, ay = (g.top + g.height / 2 - p.top) / k;
    const at = `${ax}px ${ay}px`;
    const R = coverRadius(ax, ay, hud.offsetWidth, hud.offsetHeight);
    after.animate([{ clipPath: `circle(0px at ${at})` }, { clipPath: `circle(${R}px at ${at})` }], { duration: 520, easing: 'ease-out' })
      .onfinish = () => { hud.style.background = ''; before.remove(); after.remove(); revealing = false; };
  }

  // --- Settings: plain setters, driven by the wheel ---
  const setSize = (v) => { saveSettings({ size: v }); applySize(); };
  const setTimeoutMin = (v) => {
    saveSettings({ joinTimeoutMin: v });
    joinDeadline = null;
    // runs after the picker's own "Timeout: X" flash, so this warning is the one left on screen
    if (!v) setTimeout(() => flashTip(ring, 'No timeout: the bot may queue indefinitely', 2200), 0);
  };
  const setScore = (v) => { saveSettings({ score: v }); };
  const setReadyMode = (v) => {
    isAutoReadyEnabled = v !== 'off';
    saveSettings({ autoReady: isAutoReadyEnabled, readyLate: v === 'late' });
    renderReadyState();
  };
  const setSkin = (v, from) => { saveSettings({ skin: v }); skinReveal(from); };
  const syncLayoutAttr = () => { const v = WHEEL_LAYOUTS.includes(settings.wheelLayout) ? settings.wheelLayout : 'wheel'; if (hud.dataset.wl !== v) hud.dataset.wl = v; };
  const setWheelLayout = (v) => { saveSettings({ wheelLayout: v }); syncLayoutAttr(); if (radialOpen) { closeSub(); layoutWheel(); refreshRadial(); } };
  const RESET_KEYS = ['autoReady', 'readyLate', 'size', 'joinTimeoutMin', 'skin', 'effects', 'score', 'wheelLayout'];
  let undoSnap = null, undoTimer = null, undoShowTimer = null, undoDrainAnim = null;
  function hideUndo() {
    clearTimeout(undoTimer);
    clearTimeout(undoShowTimer);
    undoSnap = null;
    if (undoDrainAnim) undoDrainAnim.cancel();
    undoEl.classList.remove('show');
  }
  function showUndo() {
    const r = hud.getBoundingClientRect(), w = undoEl.offsetWidth, ht = undoEl.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const left = Math.min(Math.max(8, r.right - w), Math.max(8, vw - w - 8));
    const top = r.top - ht - 10 >= 8 ? r.top - ht - 10 : r.bottom + 10;
    css(undoEl, { left: `${left}px`, top: `${top}px` });
    undoEl.style.setProperty('--ac', getComputedStyle(hud).getPropertyValue('--ac').trim() || '#7dd3fc');
    undoEl.classList.add('show');
    if (undoDrainAnim) undoDrainAnim.cancel();
    if (!reduceMotion) undoDrainAnim = undoDrain.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: 6000, easing: 'linear', fill: 'forwards' });
    clearTimeout(undoTimer);
    undoTimer = setTimeout(hideUndo, 6000);
  }
  function applyBack(patch) {
    saveSettings(patch);
    syncLayoutAttr();
    isAutoReadyEnabled = settings.autoReady;
    joinDeadline = null;
    refresh();
  }
  function resetAll() {
    const prev = {}, patch = {};
    RESET_KEYS.forEach((k) => { prev[k] = settings[k]; patch[k] = DEFAULTS[k]; });
    applyBack(patch);
    undoSnap = prev;
    clearTimeout(undoShowTimer);
    undoShowTimer = setTimeout(showUndo, 450); // once the HUD has settled at its default size
  }
  undoBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const prev = undoSnap;
    hideUndo();
    if (prev) applyBack(prev);
  });

  // --- The wheel: hold the eye (or right-click it) and every setting is one flick away ---
  const SKIN_NAMES = { carbon: 'Carbon', liquid: 'Liquid', minimal: 'Flat' };
  const SKIN_SWATCH = {
    carbon: 'repeating-linear-gradient(45deg,#3a3d42 0 2px,#0b0d10 2px 5px)',
    liquid: 'linear-gradient(135deg,#d7f0ff,#4f7399)',
    minimal: 'linear-gradient(#1a2029,#1a2029)',
  };
  // icon ring / option ring radius in HUD px (the HUD size scale is applied on top); they follow the chosen wheel layout
  const LAYOUT_GEO = {
    wheel:  { r1: 104, r2: 150, hw: 28, hh: 38, min: 22, max: 40 }, // icons on an arc, value text under each
    tokens: { r1: 0,   r2: 0,   hw: 0,  hh: 0,  min: 0,  max: 0 },  // a row of text under (or above) the HUD
  };
  let WHEEL_R1 = LAYOUT_GEO.wheel.r1, WHEEL_R2 = LAYOUT_GEO.wheel.r2;
  const toRad = (d) => (d * Math.PI) / 180;
  const wrap180 = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
  let subIdx = -1, subOpenTimer = null, subCloseTimer = null; // sub-ring: which icon has its options fanned out
  let wheel = null; // layout of the open wheel: { ec: eye centre on screen, k: HUD scale, step, angles, arcB }

  const onOff = (cur, set, name) => ({ cur, set, opts: [
    { v: true, t: 'On', lab: 'On', tip: `${name} on` },
    { v: false, t: 'Off', lab: 'Off', tip: `${name} off` },
  ] });
  // One icon per setting; `sub` holds its options. Click / release on the icon itself cycles to the next option.
  const RADIAL = [
    { icon: 'check', name: 'Ready', state: () => (isAutoReadyEnabled ? 'on' : 'off'), sub: { cur: () => (!isAutoReadyEnabled ? 'off' : settings.readyLate ? 'late' : 'now'), set: setReadyMode, opts: [
      { v: 'now', t: 'Now', short: 'Now', lab: 'Instant', tip: 'Click Ready Up the moment it shows' },
      { v: 'late', t: '10s', short: '10s', lab: 'At 10s', tip: 'Click Ready Up with about 10s left' },
      { v: 'off', t: 'Off', short: 'Manual', lab: 'Manual', tip: 'You click Ready Up yourself' }] } },
    { icon: 'timer', name: 'Timeout', sub: { cur: () => settings.joinTimeoutMin, set: setTimeoutMin,
      opts: [{ v: 1, t: '1m' }, { v: 2, t: '2m' }, { v: 5, t: '5m' }, { v: 0, t: 'Off' }]
        .map((o) => ({ ...o, lab: o.t, tip: o.v ? `Stop if not in the queue after ${o.t}` : 'Never stop on a timeout' })) } },
    { icon: 'trophy', name: 'Score sync', state: () => (settings.score ? 'on' : 'off'), sub: onOff(() => settings.score, setScore, 'Score sync') },
    { icon: 'drop', name: 'Skin', ring: true, sub: { cur: () => settings.skin, set: (v, el) => setSkin(v, el),
      opts: SKINS.map((v) => ({ v, t: '', lab: SKIN_NAMES[v], tip: SKIN_NAMES[v], bg: SKIN_SWATCH[v] })) } },
    { icon: 'size', name: 'Size', ring: true, sub: { cur: () => settings.size, set: (v) => { if (v === 'reset') { resetAll(); closeRadial(); } else setSize(v); },
      opts: [['S', 'Small'], ['M', 'Medium'], ['L', 'Large']].map(([v, tip]) => ({ v, t: v, lab: v, tip }))
        .concat([{ v: 'reset', t: '\u21ba', lab: 'Reset', tip: 'Click to reset everything', reset: true }]) } },
    { icon: 'layout', name: 'Layout', sub: { cur: () => settings.wheelLayout, set: (v) => setWheelLayout(v),
      opts: [
        { v: 'wheel', t: 'Arc', lab: 'Arc', tip: 'Icons on an arc' },
        { v: 'tokens', t: 'Text', lab: 'Text', tip: 'A line of text under the HUD' }] } },
  ];
  const curShort = (it) => { const o = it.sub.opts.find((x) => x.v === it.sub.cur()) || it.sub.opts[0]; return o.short || o.t || o.lab; };
  const curLab = (it) => (it.sub.opts.find((o) => o.v === it.sub.cur()) || it.sub.opts[0]).lab;
  const cycle = (it) => {
    const o = it.sub.opts.filter((x) => !x.reset);
    const i = o.findIndex((x) => x.v === it.sub.cur());
    it.sub.set(o[(i + 1) % o.length].v, radBtns[RADIAL.indexOf(it)]);
  };

  // Applied icon sends out one ring
  // The icon you just changed stays lit for a second
  let litTimer = null;
  function settle(el) {
    clearTimeout(litTimer);
    radBtns.forEach((b) => b.classList.remove('settle'));
    el.classList.add('settle');
    litTimer = setTimeout(() => el.classList.remove('settle'), 1000);
  }
  function ripple(el) {
    if (!el) return;
    settle(el);
    if (reduceMotion) return;
    const rp = h('span', 'rp');
    el.prepend(rp);
    rp.animate([{ transform: 'scale(1)', opacity: 0.9 }, { transform: 'scale(2.1)', opacity: 0 }], { duration: 520, easing: 'ease-out' }).onfinish = () => rp.remove();
  }
  // Centre readout: the aimed setting's name and value, just outside the HUD (replaces the hover tooltip on the wheel icons)
  let readoutTimer = null;
  function setReadout(i, ms) {
    clearTimeout(readoutTimer);
    if (i < 0 || !radialOpen || !radBtns || !radBtns[i]) { readout.classList.remove('on'); return; }
    readout.textContent = (radBtns[i].dataset.tip || '').replace(': ', ' \u00b7 ');
    const flip = hud.getBoundingClientRect().top < 56; // near the top of the screen: show it underneath instead
    readout.style.top = flip ? 'calc(100% + 8px)' : 'auto';
    readout.style.bottom = flip ? 'auto' : 'calc(100% + 8px)';
    readout.classList.add('on');
    if (ms) readoutTimer = setTimeout(() => readout.classList.remove('on'), ms);
  }
  // Aimed icon (-1 = none): updates the centre readout; in the text row the accent underline glides under that token
  let tokHover = -1;
  function updateUl(snap) {
    const i = tokHover >= 0 ? tokHover : subIdx; // while its choices are open the token keeps the line
    if (i < 0 || !wheel || wheel.lay !== 'tokens' || !radialOpen || !wheel.ws || !wheel.ws[i]) { tokUl.classList.remove('on'); return; }
    const fresh = !tokUl.classList.contains('on');
    const quick = fresh || snap; // appearing (or re-laid-out): jump to the spot, then fade in
    if (quick) tokUl.style.transition = 'none';
    tokUl.style.translate = `${wheel.xs[i] - wheel.ws[i] / 2 + 6 - wheel.railL}px 0`;
    tokUl.style.width = `${Math.max(8, wheel.ws[i] - 12)}px`;
    if (quick) { void tokUl.offsetWidth; tokUl.style.transition = ''; }
    tokUl.classList.add('on');
  }
  function aimTrack(i) {
    setReadout(i);
    tokHover = i;
    updateUl();
  }

  // Hold an icon: its full list of choices opens. A plain tap still cycles to the next value.
  const holdState = RADIAL.map(() => ({ t: null, fired: false }));
  function bindHold(el, i) {
    const st = holdState[i];
    el.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      st.fired = false;
      clearTimeout(st.t);
      st.t = setTimeout(() => { st.fired = true; openSub(i, true); }, 420);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => el.addEventListener(ev, () => clearTimeout(st.t)));
  }
  radBtns = RADIAL.map((it, i) => {
    const b = h('button', 'rb');
    b.innerHTML = svgIcon(ICONS[it.icon]);
    b.append(h('span', 'rv')); // the current value, written under the icon
    b.style.setProperty('--i', String(i));
    bindHold(b, i);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (holdState[i].fired) { holdState[i].fired = false; return; } // the hold already opened the choices
      if (it.ring) { if (subIdx === i) closeSub(); else openSub(i); return; } // Skin / Size: one tap opens the choices
      closeSub(); // a ring from another icon never stays open behind this tap
      cycle(it); refreshRadial(); setReadout(i, 1400); ripple(b); // everything else: one tap changes it and says what it changed to
      if (!reduceMotion) b.animate([{ scale: 1 }, { scale: 1.12 }, { scale: 1 }], { duration: 220, easing: 'ease-out' });
    });
    b.addEventListener('pointerenter', () => clearTimeout(subCloseTimer));
    b.addEventListener('pointerleave', armSubClose);
    b.addEventListener('pointerenter', () => aimTrack(i));
    b.addEventListener('pointerleave', () => aimTrack(-1));
    rad.append(b);
    return b;
  });

  // A thin ring marks the current choice and glides to the new one when you pick
  const selRing = h('span', 'selring');
  rad.append(selRing);
  function moveSelRing() {
    if (subIdx < 0) { selRing.classList.remove('on'); return; }
    const s = RADIAL[subIdx].sub, cur = s.cur();
    const j = subBtns.findIndex((b, k) => !!s.opts[k] && s.opts[k].v === cur);
    if (j < 0) { selRing.classList.remove('on'); return; }
    const b = subBtns[j], first = !selRing.classList.contains('on');
    if (first) selRing.style.transition = 'none'; // first appearance: no glide from wherever it was last
    selRing.style.setProperty('--sx', b.style.getPropertyValue('--x'));
    selRing.style.setProperty('--sy', b.style.getPropertyValue('--y'));
    selRing.style.width = `${b.offsetWidth + 8}px`;
    selRing.style.height = `${b.offsetHeight + 8}px`;
    selRing.style.borderRadius = b.classList.contains('sw') ? '50%' : '18px';
    if (first) { void selRing.offsetWidth; selRing.style.transition = ''; }
    selRing.classList.add('on');
  }

  // The sub-ring: four reusable option buttons (Timeout and Size have four); positions are set when it opens
  const subBtns = [0, 1, 2, 3].map((j) => {
    const b = h('button', 'sb');
    b.style.setProperty('--j', String(j));
    b.addEventListener('pointerenter', () => clearTimeout(subCloseTimer));
    b.addEventListener('pointerleave', armSubClose);
    b.addEventListener('click', (e) => { e.stopPropagation(); pickSub(j, true); });
    rad.append(b);
    return b;
  });

  // The longest run of directions in which a (2*hw x 2*hh) box, R px out from the eye, stays on screen.
  // That is how the wheel always opens toward the page, whichever corner the HUD sits in.
  function freeArc(ec, k, R, hw, hh, skip) {
    // the right side stops where the HUD docks, so the wheel never opens over the site's right toolbar (or an open drawer)
    const vw = document.documentElement.clientWidth - Math.max(0, edgeR(panelR) - 12), vh = document.documentElement.clientHeight, m = 12;
    const ok = Array.from({ length: 360 }, (_, d) => {
      const x = ec.x + Math.cos(toRad(d)) * R * k, y = ec.y + Math.sin(toRad(d)) * R * k;
      return !(skip && skip(d)) && x - hw * k >= m && x + hw * k <= vw - m && y - hh * k >= m && y + hh * k <= vh - m;
    });
    if (ok.every(Boolean)) return { start: 0, len: 360 };
    let best = { start: 180, len: 0 };
    for (let a = 0; a < 360; a++) {
      if (!ok[a] || ok[(a + 359) % 360]) continue; // only start at the beginning of a run
      let len = 0;
      while (len < 360 && ok[(a + len) % 360]) len++;
      if (len - 1 > best.len) best = { start: a, len: len - 1 }; // len = first to last usable direction
    }
    return best.len ? best : { start: 180, len: 180 };
  }

  // Text row layout: the settings are a line of tappable text under the HUD (above it when there is no room below)
  function layoutTokens(ec) {
    const vw = document.documentElement.clientWidth - Math.max(0, edgeR(panelR) - 12), vh = document.documentElement.clientHeight, m = 8;
    const hr = hud.getBoundingClientRect();
    const widths = radBtns.map((b) => b.offsetWidth || 56), gap = 6;
    const total = widths.reduce((a, w) => a + w, 0) + gap * (widths.length - 1);
    const left = Math.max(m, Math.min(vw - m - total, ec.x - total / 2));
    const below = hr.bottom + 8 + 24 + 40 < vh; // room for the row and the choices beneath it
    const y = below ? hr.bottom + 8 + 11 : hr.top - 8 - 11;
    wheel = { ec, k: 1, step: 30, angles: RADIAL.map(() => 0), lay: 'tokens', rad: RADIAL.map(() => 0), outerR: 0, arcB: { start: 0, len: 0 }, below, rowY: y, xs: [] };
    let x = left;
    radBtns.forEach((b, i) => {
      wheel.xs[i] = x + widths[i] / 2;
      b.style.setProperty('--x', `${Math.round(x - ec.x)}px`); // left edge of this token, relative to the eye
      b.style.setProperty('--y', `${Math.round(y - ec.y)}px`);
      b.style.setProperty('--lx', '0');
      b.style.setProperty('--ly', '1');
      x += widths[i] + gap;
    });
    trackPath.setAttribute('d', ''); trackDiv.setAttribute('d', '');
    // the frosted rail: a little wider than the row, drawn out from the eye's x position
    const railL = left - 18, railW = total + 36, fromEye = Math.max(0, Math.min(railW, ec.x - railL));
    wheel.ws = widths;
    wheel.railL = railL;
    trail.style.translate = `${railL - ec.x}px ${y - ec.y - 15}px`;
    trail.style.width = `${railW}px`;
    trail.style.setProperty('--cl', `${fromEye}px`);
    trail.style.setProperty('--cr', `${railW - fromEye}px`);
    trail.querySelectorAll('.tsep').forEach((d) => d.remove());
    const grpAt = RADIAL.findIndex((it) => it.ring); // the look settings (Skin, Size, Layout) start here
    for (let i = 0; i < widths.length - 1; i++) {
      const sep = h('div', i + 1 === grpAt ? 'tsep split' : 'tsep');
      sep.style.left = `${wheel.xs[i] + widths[i] / 2 + gap / 2 - railL}px`;
      trail.append(sep);
    }
    updateUl(true);
  }

  function layoutWheel() {
    syncLayoutAttr();
    const lay = WHEEL_LAYOUTS.includes(settings.wheelLayout) ? settings.wheelLayout : 'wheel', G = LAYOUT_GEO[lay];
    WHEEL_R1 = G.r1;
    WHEEL_R2 = G.r2;
    const r = ring.getBoundingClientRect();
    rad.style.scale = String(1 / hudScale()); // the wheel keeps the same real size whatever the HUD size (S / M / L)
    const k = 1;
    const ec = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    // the label chip sits under the ring: never open the wheel over it (directions pointing down)
    const skip = hud.classList.contains('orb') ? null : (d) => Math.sin(toRad(d)) > 0.6;
    if (lay === 'tokens') { layoutTokens(ec); return; }
    const gaps = RADIAL.length - 1;
    const A = freeArc(ec, k, WHEEL_R1, G.hw, G.hh, skip); // the wheel layout is 38 tall: icon + the value text under it
    // 40 degrees apart at most. When the free arc is short (the orb in a bottom corner) the icons squeeze closer, down to the
    // layout's minimum, instead of spilling past the screen edge where their value text would be cut off
    const grp = RADIAL.findIndex((x) => x.ring), GAP = grp > 0 ? 8 : 0; // a small extra gap where the look settings (Skin, Size, Layout) begin
    const step = Math.max(G.min, Math.min(G.max, (A.len - GAP) / gaps));
    const start = A.start + Math.max(0, (A.len - gaps * step - GAP) / 2);
    const angles = RADIAL.map((_, i) => start + i * step + (grp > 0 && i >= grp ? GAP : 0));
    wheel = { ec, k, step, angles, lay, rad: angles.map(() => WHEEL_R1), outerR: WHEEL_R1 + 18, arcB: freeArc(ec, k, WHEEL_R2, 29, 23, skip) };
    // the track: a faint arc just past the first and last icon
    const P = (a) => `${(Math.cos(toRad(a)) * WHEEL_R1).toFixed(1)} ${(Math.sin(toRad(a)) * WHEEL_R1).toFixed(1)}`;
    const a0 = angles[0] - 5, a1 = angles[gaps] + 5;
    wheel.a0 = a0;
    wheel.a1 = a1;
    trackPath.setAttribute('d', `M${P(a0)}A${WHEEL_R1} ${WHEEL_R1} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${P(a1)}`);
    if (grp > 0) {
      const dm = (angles[grp - 1] + angles[grp]) / 2, cx = Math.cos(toRad(dm)), cy = Math.sin(toRad(dm));
      trackDiv.setAttribute('d', `M${(cx * (WHEEL_R1 - 15)).toFixed(1)} ${(cy * (WHEEL_R1 - 15)).toFixed(1)}L${(cx * (WHEEL_R1 + 15)).toFixed(1)} ${(cy * (WHEEL_R1 + 15)).toFixed(1)}`);
    } else trackDiv.setAttribute('d', '');
    radBtns.forEach((b, i) => {
      b.style.setProperty('--x', `${Math.round(Math.cos(toRad(angles[i])) * WHEEL_R1)}px`);
      b.style.setProperty('--y', `${Math.round(Math.sin(toRad(angles[i])) * WHEEL_R1)}px`);
      b.style.setProperty('--lx', Math.cos(toRad(angles[i])).toFixed(2)); // the value label sits outward from the eye, away from its neighbours
      b.style.setProperty('--ly', Math.sin(toRad(angles[i])).toFixed(2));
      b.style.setProperty('--ang', `${angles[i]}deg`); // polar form of the same spot, for the arc entrance
      b.style.setProperty('--rad', `${WHEEL_R1}px`);
    });
  }

  function refreshSub() {
    if (subIdx < 0) return;
    const s = RADIAL[subIdx].sub, cur = s.cur();
    subBtns.forEach((b, j) => b.classList.toggle('cur', !!s.opts[j] && s.opts[j].v === cur));
    moveSelRing();
  }

  // Options sit on a second ring outside the icons, evenly spaced (~44px), centred on their icon as far as the screen allows
  function openSub(i, force) { // force: opened by holding an icon, so it works for every setting, not just Skin / Size / Layout
    if (!radialOpen || !wheel || subIdx === i || !RADIAL[i].sub || (!RADIAL[i].ring && !force)) return;
    const s = RADIAL[i].sub, n = s.opts.length, A = wheel.arcB;
    clearTimeout(subCloseTimer);
    subIdx = i;
    updateUl();
    let delta = (2 * Math.asin(25 / WHEEL_R2) * 180) / Math.PI;
    if ((n - 1) * delta > A.len) delta = A.len / (n - 1);
    const span = (n - 1) * delta, mid = A.start + A.len / 2, pa = wheel.angles[i];
    const lim = Math.max(0, A.len / 2 - span / 2);
    const dc = Math.max(-lim, Math.min(lim, wrap180(pa - mid)));
    const P2 = (a) => `${(Math.cos(toRad(a)) * WHEEL_R2).toFixed(1)} ${(Math.sin(toRad(a)) * WHEEL_R2).toFixed(1)}`;
    trackConn.setAttribute('d', `M${P2(mid + dc - span / 2)}A${WHEEL_R2} ${WHEEL_R2} 0 0 1 ${P2(mid + dc + span / 2)}`);
    trackConn.style.strokeDashoffset = '0';
    trackConn.style.opacity = '.5';
    subBtns.forEach((b, j) => {
      const o = s.opts[j];
      b.classList.toggle('shown', !!o);
      if (!o) return;
      const a = toRad(mid + dc + (j - (n - 1) / 2) * delta);
      b.style.setProperty('--px', `${Math.round(Math.cos(toRad(pa)) * wheel.rad[i])}px`); // starts at its icon...
      b.style.setProperty('--py', `${Math.round(Math.sin(toRad(pa)) * wheel.rad[i])}px`);
      b.style.setProperty('--x', `${Math.round(Math.cos(a) * WHEEL_R2)}px`);          // ...and fans out to here
      b.style.setProperty('--y', `${Math.round(Math.sin(a) * WHEEL_R2)}px`);
      b.textContent = o.t;
      b.classList.toggle('sw', !!o.bg);
      b.style.backgroundImage = o.bg || '';
      b.dataset.tip = b.ariaLabel = o.tip;
    });
    if (wheel.lay === 'tokens') { // text row: the choices form a short row beneath (or above) the token that was held
      const ws = subBtns.map((b, j) => (s.opts[j] ? b.offsetWidth || 44 : 0)), gap = 8;
      const total = ws.reduce((a, w) => a + w, 0) + gap * (n - 1);
      const vw = document.documentElement.clientWidth - Math.max(0, edgeR(panelR) - 12);
      let x = Math.max(8, Math.min(vw - 8 - total, wheel.xs[i] - total / 2));
      const y = wheel.rowY + (wheel.below ? 1 : -1) * 34;
      subBtns.forEach((b, j) => {
        if (!s.opts[j]) return;
        b.style.setProperty('--x', `${Math.round(x + ws[j] / 2 - wheel.ec.x)}px`);
        b.style.setProperty('--y', `${Math.round(y - wheel.ec.y)}px`);
        b.style.setProperty('--px', `${Math.round(wheel.xs[i] - wheel.ec.x)}px`);
        b.style.setProperty('--py', `${Math.round(wheel.rowY - wheel.ec.y)}px`);
        x += ws[j] + gap;
      });
      trackConn.setAttribute('d', '');
    }
    radBtns.forEach((b, k) => b.classList.toggle('parent', k === i));
    hud.classList.add('sub-open');
    refreshSub();
  }

  function closeSub() {
    clearTimeout(subOpenTimer);
    clearTimeout(subCloseTimer);
    if (subIdx < 0) return;
    subIdx = -1;
    updateUl();
    hud.classList.remove('sub-open');
    trackConn.style.strokeDashoffset = '100';
    trackConn.style.opacity = '0';
    subBtns.forEach((b) => b.classList.remove('shown', 'aim'));
    selRing.classList.remove('on');
    radBtns.forEach((b) => b.classList.remove('parent'));
  }

  function armSubClose() {
    clearTimeout(subCloseTimer);
    if (subIdx >= 0 && !wheelHeld) subCloseTimer = setTimeout(closeSub, 600);
  }

  // Which option button (if any) is under the pointer; a little slack so a flick doesn't have to be exact, and the nearest centre wins
  function subAt(x, y) {
    if (subIdx < 0) return -1;
    let best = -1, bd = Infinity;
    subBtns.forEach((b, j) => {
      if (!b.classList.contains('shown')) return;
      const q = b.getBoundingClientRect();
      if (x < q.left - 6 || x > q.right + 6 || y < q.top - 6 || y > q.bottom + 6) return;
      const d = Math.hypot(x - (q.left + q.width / 2), y - (q.top + q.height / 2));
      if (d < bd) { bd = d; best = j; }
    });
    return best;
  }

  function pickSub(j, clicked) {
    const p = subIdx;
    if (p < 0) return;
    const it = RADIAL[p], o = it.sub.opts[j];
    if (!o) return;
    if (o.reset && !clicked) { flashTip(subBtns[j], 'Click to reset everything'); return; } // never reset by accident on a flick release
    it.sub.set(o.v, subBtns[j]);
    if (o.reset) { closeSub(); return; } // the wheel folds away and the Undo pill takes over
    refreshRadial();
    setReadout(p, 1400);
    ripple(radBtns[p]);
    closeSub();
  }

  // Score sync is failing (reported by the sync loop): the Score button turns amber and says so
  let scoreIssue = false;
  function setScoreIssue(v) {
    if (v === scoreIssue) return;
    scoreIssue = v;
    refreshRadial();
    if (v && settings.score) showTempCap('Score sync unavailable · retrying');
  }

  function refreshRadial() {
    if (!radBtns) return;
    syncLayoutAttr();
    radBtns.forEach((b, i) => {
      const it = RADIAL[i];
      const warn = it.icon === 'trophy' && scoreIssue && settings.score;
      b.dataset.tip = b.ariaLabel = warn ? 'Score sync unavailable · retrying' : `${it.name}: ${curLab(it)}`;
      const rv = b.lastElementChild, nv = warn ? 'Retry' : curShort(it);
      if (rv.textContent !== nv) { // the value rolls in from above
        const had = rv.textContent;
        rv.textContent = nv;
        if (had && radialOpen && !reduceMotion) rv.animate([{ transform: 'translateY(-7px) scale(.85)', opacity: 0 }, { transform: 'scale(1.2)', opacity: 1, offset: 0.55 }, { transform: 'none', opacity: 1 }], { duration: 300, easing: 'ease-out' });
      }
      const st = it.state && it.state();
      b.classList.toggle('on', st === 'on' && !warn);
      b.classList.toggle('off', st === 'off');
      b.classList.toggle('warn', warn);
      if (tipTarget === b) showTip(b);
    });
    if (radialOpen && wheel && wheel.lay === 'tokens') layoutWheel(); // token widths follow their values
    // the eye's own tooltip doubles as a settings summary
    const ready = RADIAL.find((x) => x.icon === 'check'), to = RADIAL.find((x) => x.icon === 'timer');
    tipSummary = `\nReady ${curLab(ready)} \u00b7 Timeout ${curShort(to)} \u00b7 Score ${settings.score ? 'On' : 'Off'}\n${SKIN_NAMES[settings.skin]} \u00b7 Size ${settings.size}`;
    if (!/\(PAUSED\)$/.test(currentStatus.text)) ring.dataset.tip = ringTip();
    if (tipTarget === ring) showTip(ring);
    refreshSub();
  }

  let settleTimer = null; // after the opening sweep the icons answer the cursor with no stagger delay
  function openRadial() {
    if (radialOpen) return;
    radialOpen = true;
    hideTip();
    layoutWheel();
    refreshRadial();
    veil.style.setProperty('--vx', `${wheel.ec.x}px`);
    veil.style.setProperty('--vy', `${wheel.ec.y}px`);
    veil.classList.add('on');
    hud.classList.add('rad-open');
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => hud.classList.add('settled'), 520);
    placeCap();
    learn('hold');
  }

  function closeRadial() {
    if (!radialOpen) return;
    closeSub();
    radialOpen = false;
    wheel = null;
    clearTimeout(settleTimer);
    radBtns.forEach((b) => b.style.removeProperty('--prox'));
    hud.classList.remove('rad-open', 'aiming', 'settled');
    veil.classList.remove('on');
    tokHover = -1;
    tokUl.classList.remove('on');
    setReadout(-1);
    placeCap();
  }

  window.addEventListener('mousedown', (e) => {
    if (radialOpen && !e.composedPath().includes(ring)) closeRadial();
  }, { signal });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !radialOpen) return;
    const inWheel = !!root.activeElement && rad.contains(root.activeElement);
    closeRadial();
    if (inWheel) ring.focus(); // keyboard users land back on the eye instead of losing focus to the page
  }, { signal });

  // Weapon wheel: hold the eye, flick toward an icon (it lights up), release to apply it.
  // Rest on an icon for a moment and its option ring fans out: flick on to an option and release to set it directly.
  // Releasing near the eye or away from every icon just leaves the ring open.
  function wheelIndex(x, y) {
    if (!wheel) return -1;
    const dx = x - wheel.ec.x, dy = y - wheel.ec.y;
    if (Math.hypot(dx, dy) < Math.max(12, 18 * wheel.k)) return -1;
    if (wheel.lay === 'tokens') return -1; // the text row is tapped, not flicked
    const a = (Math.atan2(dy, dx) * 180) / Math.PI;
    let best = -1, bd = wheel.step * 0.75;
    wheel.angles.forEach((t, i) => {
      const d = Math.abs(wrap180(a - t));
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }
  const outerZone = (x, y) => !!wheel && subIdx >= 0 && wheel.outerR > 0 && Math.hypot(x - wheel.ec.x, y - wheel.ec.y) > wheel.outerR * wheel.k; // out among the options
  let aimIdx = -2; // the icon the wheel is pointing at (so the dwell timer only restarts when that changes)
  window.addEventListener('pointermove', (e) => {
    if (!wheelHeld || !radBtns || !wheel) return;
    // aim ray: a thin line from the eye toward the cursor
    const rx = e.clientX - wheel.ec.x, ry = e.clientY - wheel.ec.y;
    ray.style.width = `${Math.min(260, Math.max(0, Math.hypot(rx, ry) - 14))}px`;
    ray.style.transform = `rotate(${Math.atan2(ry, rx)}rad) translateX(14px)`;
    const j = subAt(e.clientX, e.clientY);
    subBtns.forEach((b, k) => b.classList.toggle('aim', k === j));
    if (j >= 0) { radBtns.forEach((b) => b.classList.remove('aim')); return; } // pointing at an option: keep the ring as it is
    if (outerZone(e.clientX, e.clientY)) return;                              // travelling between icon and option
    const i = wheelIndex(e.clientX, e.clientY);
    radBtns.forEach((b, k) => b.classList.toggle('aim', k === i));
    aimTrack(i);
    if (i !== aimIdx) {
      aimIdx = i;
      clearTimeout(subOpenTimer);
      if (subIdx >= 0 && i !== subIdx) closeSub();
      if (i >= 0 && i !== subIdx && RADIAL[i].ring) subOpenTimer = setTimeout(() => openSub(i), 200);
    }
  }, { signal });
  window.addEventListener('pointerup', (e) => {
    if (!wheelHeld) return;
    wheelHeld = false;
    hud.classList.remove('aiming');
    aimTrack(-1);
    aimIdx = -2;
    clearTimeout(subOpenTimer);
    radBtns.forEach((b) => b.classList.remove('aim'));
    subBtns.forEach((b) => b.classList.remove('aim'));
    const j = subAt(e.clientX, e.clientY);
    if (j >= 0) { pickSub(j, false); setTimeout(closeRadial, 900); return; } // released on an option: set it, then fold the ring
    const outer = outerZone(e.clientX, e.clientY);
    closeSub();
    if (outer) return;
    const i = wheelIndex(e.clientX, e.clientY);
    if (i < 0) return;
    if (RADIAL[i].ring) { cycle(RADIAL[i]); refreshRadial(); setReadout(i, 1400); ripple(radBtns[i]); } // released on Skin / Size: step to the next choice
    else radBtns[i].click();
    setTimeout(closeRadial, 900); // let the toast show, then fold the ring
  }, { signal });

  // Proximity: an icon swells a little as the cursor nears it (hover mode; while you hold and flick, the aimed icon lights up instead)
  let proxRaf = 0, proxEv = null;
  window.addEventListener('pointermove', (e) => {
    if (!radialOpen || wheelHeld || !wheel || !radBtns || reduceMotion) return;
    proxEv = e;
    if (proxRaf) return;
    proxRaf = requestAnimationFrame(() => {
      proxRaf = 0;
      if (!radialOpen || !wheel || !proxEv || wheel.lay === 'tokens') return;
      radBtns.forEach((b, i) => {
        const cx = wheel.ec.x + Math.cos(toRad(wheel.angles[i])) * WHEEL_R1 * wheel.k;
        const cy = wheel.ec.y + Math.sin(toRad(wheel.angles[i])) * WHEEL_R1 * wheel.k;
        const d = Math.hypot(proxEv.clientX - cx, proxEv.clientY - cy);
        b.style.setProperty('--prox', Math.max(0, Math.min(1, 1 - (d - 20) / 60)).toFixed(2));
      });
    });
  }, { signal });

  // Stop this HUD's loops if the site removes it and a fresh one is built
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(trackRaf);
    clearTimeout(avoidTimer);
    clearTimeout(subOpenTimer);
    clearTimeout(subCloseTimer);
    clearTimeout(undoTimer);
    clearTimeout(undoShowTimer);
    clearTimeout(recentreTimer);
    clearTimeout(relayoutTimer);
    clearTimeout(settleTimer);
    clearTimeout(tempCapTimer);
    clearTimeout(welcomeTimer);
    clearTimeout(scaleTimer);
    clearTimeout(litTimer);
    cancelAnimationFrame(specRaf);
    cancelAnimationFrame(proxRaf);
  });

  // --- Assemble ---
  bin.append(welcome);
  const inner = h('div', 'inner');
  inner.append(header, body);
  const readout = h('div', 'readout'); // centre readout: aimed wheel setting
  hud.append(inner, readout);
  syncLayoutAttr();

  if (PROPS_OK) hud.classList.add('arc');

  // Apply saved state, then dock to corner
  applyEffects();
  applyMinimized();
  applySize();
  applySkin();
  applyAnchor();
  document.body.appendChild(host);

  renderReadyState();
  renderTimer(true);
  renderToggleState();
  fitWidth(true);
  refreshRadial();

  function refresh() {
    applyEffects();
    applyMinimized();
    applySize();
    applySkin();
    applyAnchor();
    renderReadyState();
    renderTimer(true);
    welcome.hidden = settings.welcomed;
    refreshRadial();
  }
  function sleep() { syncOrb(); fitWidth(); }
  const setBusy = (v) => { if (busy === v) return; busy = v; applyEffects(); };
  // The site changed page: one dip-and-bounce says the HUD re-scanned
  function dip() {
    if (reduceMotion) return;
    hud.animate([{ translate: '0 0' }, { translate: '0 8px', offset: 0.3 }, { translate: '0 -3px', offset: 0.65 }, { translate: '0 0' }], { duration: 440, easing: 'ease-out' });
  }
  // Back on the tab: a ping from the eye and a brief brightening
  function pulse() {
    if (reduceMotion) return;
    ringPing.animate([{ transform: 'scale(1)', opacity: 0.8 }, { transform: 'scale(3)', opacity: 0 }], { duration: 650, easing: 'ease-out' });
    hud.animate([{ filter: 'brightness(1.4)' }, { filter: 'none' }], { duration: 450, easing: 'ease-out' });
  }
  // Landed on a match page: one green pass of light around the ring
  function entered() {
    if (reduceMotion) return;
    sweep(STATE.readied, false, true);
    ringPing.animate([{ transform: 'scale(1)', opacity: 0.8 }, { transform: 'scale(3)', opacity: 0 }], { duration: 650, easing: 'ease-out' });
  }
  hudApi = { renderStatus, renderTimer, refresh, shake, sleep, scored, setBusy, scoreIssue: setScoreIssue, dip, pulse, entered };

  if (!reduceMotion) hud.animate([{ opacity: 0, translate: '28px 0' }, { opacity: 1, translate: '0 0' }], { duration: 350, easing: 'ease-out' }); // slides in from the right edge
  if (!reduceMotion) ticks.forEach((t, i) => t.animate([{ opacity: 0, strokeWidth: 0 }], { duration: 260, delay: 150 + i * 28, easing: 'ease-out', fill: 'backwards' })); // the dial draws in clockwise

  function avoidSiteUI() {
    lastAvoid = Date.now();
    if (document.hidden || !hud.isConnected || modalOpen) return;
    senseBackdrop(); // throttled inside: re-reads the colours behind the HUD about once a second
    placeCap();
    const r = hud.getBoundingClientRect();
    const base = r.bottom + lift;
    const top = r.top + lift;
    let need = 0;
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 3; j++) {
        const x = r.left + (r.width * (i + 0.5)) / 4;
        const y = top + ((base - top) * (j + 0.5)) / 3;
        for (const el of document.elementsFromPoint(x, y)) {
          if (el === host || el === document.documentElement || el === document.body) continue;
          let n = el;
          while (n && n !== document.body && getComputedStyle(n).position !== 'fixed') n = n.parentElement;
          if (!n || n === document.body) continue;
          const b = n.getBoundingClientRect();
          if (b.height > 200) continue;
          need = Math.max(need, base - b.top + 8);
        }
      }
    }
    const next = Math.min(140, Math.max(0, Math.round(need)));

    if (Math.abs(next - lift) > 1) {
      lift = next;
      applyAnchor();
    }
    if (trackRaf) return; // a panel is sliding right now: the frame loop owns the sideways position
    const sc = scanPanels();
    panelElR = sc.elR;
    if (Math.abs(sc.pr - panelR) > 1) {
      panelR = sc.pr;
      following = false; // not mid-slide: glide there
      applyAnchor();
    }
  }

  // A big fixed panel hugging the right screen edge (e.g. the missions / alerts drawer): the HUD slides out of its way
  function scanPanels() {
    const cw = document.documentElement.clientWidth, ch = document.documentElement.clientHeight;
    const out = { pr: 0, elR: null };
    for (const y of [ch * 0.3, ch * 0.7]) {
      for (const el of document.elementsFromPoint(cw - 6, y)) {
        if (el === host || el === document.documentElement || el === document.body) continue;
        let n = el;
        while (n && n !== document.body && getComputedStyle(n).position !== 'fixed') n = n.parentElement;
        if (!n || n === document.body) continue;
        const b = n.getBoundingClientRect();
        if (b.height < ch * 0.6 || b.width < 140 || b.width > cw * 0.7) continue;
        if (b.right >= cw - 6) { const v = Math.round(cw - b.left); if (v > out.pr) { out.pr = v; out.elR = n; } }
      }
    }
    return out;
  }

  // Cheap per-frame read of the panels already found (no hit-testing)
  function readPanels() {
    const cw = document.documentElement.clientWidth;
    let pr = 0;
    if (panelElR && panelElR.isConnected) {
      const b = panelElR.getBoundingClientRect();
      if (b.width > 0 && b.right >= cw - 6) pr = Math.max(0, Math.round(cw - b.left));
    }
    return { pr };
  }

  // While a panel slides in or out, follow its edge every frame so the HUD moves WITH it as one motion
  function startTrack() {
    trackStart = performance.now();
    trackUntil = trackStart + 1100;
    rawR = panelR;
    if (!trackRaf) trackRaf = requestAnimationFrame(trackStep);
  }
  function trackStep(now) {
    trackRaf = 0;
    if (document.hidden || !hud.isConnected) { following = false; return; }
    if (!panelElR && (now - trackStart < 450 || scanTick++ % 3 === 0)) { // not found yet (still off-screen): look every frame at first, then every few
      panelElR = scanPanels().elR;
    }
    const { pr } = readPanels();
    const dr = pr - rawR;
    rawR = pr;
    const smooth = Math.abs(dr) <= 90;
    // lead by one frame: the panel animates on the compositor, slightly ahead of what the page can read
    const tr = smooth ? Math.max(0, pr + dr) : pr;
    if (tr !== panelR) {
      const jump = Math.abs(tr - panelR) > 90; // instant show/hide: glide instead of follow
      following = !jump;
      panelR = tr;
      applyAnchor();
      trackUntil = Math.max(trackUntil, now + 350); // keep following while it is still moving
    }
    if (now < trackUntil) trackRaf = requestAnimationFrame(trackStep);
    else { following = false; if (!panelR) panelElR = null; applyAnchor(); }
  }

  // Re-check soon after clicks / transitions (that is when site panels open), not only on the timer
  let avoidTimer = null, lastAvoid = 0;
  const scheduleAvoid = () => {
    if (avoidTimer) return; // one pending check at a time, at most ~3 per second
    avoidTimer = setTimeout(() => { avoidTimer = null; avoidSiteUI(); }, Math.max(160, 350 - (Date.now() - lastAvoid)));
  };
  document.addEventListener('click', () => { startTrack(); scheduleAvoid(); }, { capture: true, signal });
  document.addEventListener('transitionend', scheduleAvoid, { capture: true, signal });
  // Site tooltips (e.g. the right toolbar's "Collapse" label) open to the left of the toolbar and can land under the HUD.
  // While the cursor is on the strip beside the HUD (that toolbar), fade the HUD out; it returns when the cursor leaves.
  let ghostRaf = 0, mx = 0, my = 0;
  const syncGhost = () => {
    ghostRaf = 0;
    const r = hud.getBoundingClientRect();
    // hover lift: once lifted, the 3px band the HUD just rose out of still counts as inside, so it can't flicker
    if (!radialOpen) hud.classList.toggle('lift', mx >= r.left && mx <= r.right && my >= r.top && my <= r.bottom + (hud.classList.contains('lift') ? 3 : 0));
    // not while a big site panel (missions / alerts drawer) is open: the HUD already sits beside it and the cursor is meant to be there
    if (radialOpen || panelR > 0) { hud.classList.remove('ghost'); return; }
    hud.classList.toggle('ghost', mx > r.right + 4 && my > r.top - 50 && my < r.bottom + 50);
  };
  document.addEventListener('mousemove', (e) => {
    mx = e.clientX; my = e.clientY;
    if (!ghostRaf) ghostRaf = requestAnimationFrame(syncGhost);
  }, { passive: true, signal });
  document.documentElement.addEventListener('mouseleave', () => hud.classList.remove('ghost', 'lift'), { signal });
  window.addEventListener('scroll', () => { scrollAt = performance.now(); clearTimeout(scrollT); scrollT = setTimeout(() => senseBackdrop(true), 260); }, { capture: true, passive: true, signal });
  const siteTimer = setInterval(avoidSiteUI, 900);
  signal.addEventListener('abort', () => clearInterval(siteTimer));
  window.addEventListener('resize', avoidSiteUI, { signal });
  window.addEventListener('resize', () => {
    clearTimeout(scaleTimer);
    scaleTimer = setTimeout(() => { if (hudScale() !== lastScale) applySize(); }, 150); // small window / high zoom: one notch smaller
  }, { signal });
  avoidSiteUI();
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
    if (hudApi) hudApi.setBusy(false);
    if (isBotEnabled) {
      const phase = pageSnapshot().phase;
      updateHUDStatus(phase);
    }
    return;
  }

  const snap = pageSnapshot();
  modalOpen = !!readyBtn || (snap.found && !snap.cancelled);
  if (hudApi) hudApi.setBusy(modalOpen);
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
let lastPath = location.pathname;
function tick() {
  const nowT = Date.now();
  if (nowT - lastTickAt < 140) return; // the site's own countdown mutates the DOM constantly
  lastTickAt = nowT;
  if (location.pathname !== lastPath) {
    const wasMatch = lastPath.includes('/match/');
    lastPath = location.pathname;
    if (hudApi) { hudApi.dip(); if (!wasMatch && lastPath.includes('/match/')) hudApi.entered(); }
  }
  if (!isBotEnabled) {
    const t = Date.now();
    if (t - lastIdleTick < 500) return;
    lastIdleTick = t;
  }
  runTick();
  if (hudApi) hudApi.renderTimer(false);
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

  // Tab owner: claim when this tab is focused on a page with a Play button; owner pings so others know it's alive
  const claimIfPlayable = () => { if (!document.hidden && findPlayButton()) claimOwner(); };
  window.addEventListener('focus', claimIfPlayable);
  document.addEventListener('visibilitychange', claimIfPlayable);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && hudApi) hudApi.pulse(); });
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
        if (hudApi) hudApi.refresh();
      }
      const on = settings.enabled === true;
      if (on === isBotEnabled) return;
      isBotEnabled = on;
      pauseReason = null;
      if (!on) joinDeadline = null;
      if (typeof renderToggleState === 'function') renderToggleState();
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
  let glanceEl = null;   // the header number that just changed (the eye glances at it)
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
    glanceEl = el;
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
  let issue = false;    // the HUD has been told that score sync is struggling
  let warnedHeader = false;
  const setIssue = (v) => {
    if (v === issue) return;
    issue = v;
    if (hudApi && hudApi.scoreIssue) hudApi.scoreIssue(v);
  };

  async function sync() {
    const id = matchId();
    if (busy && Date.now() - busyAt > 12000) busy = false; // watchdog
    if (busy || document.hidden || !id || !settings.score || id === doneId) return;
    if (id !== lastId) { lastId = id; lastSig = ''; prevLive = null; noHeader = 0; warnedHeader = false; setIssue(false); } // new match: the first read is not a score change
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
      if (!data) return;

      const maps = data.maps || [];
      const scored = maps.filter((m) => m.firstScore != null && m.secondScore != null);
      const open = scored.find((m) => !m.isFinished);

      // The match's own score is already a number (0) before it starts, so it only means "finished" once no scored map is still being played.
      // The site draws final scores itself: nothing left to poll.
      const cs = data.scores && data.scores.challengerTeam && data.scores.challengerTeam.score;
      if (/^\d+$/.test(String(cs)) && !open && (scored.length || (maps.length && maps.every((m) => m.isFinished)))) {
        doneId = id;
        setIssue(false);
        return;
      }
      if (!scored.length) { setIssue(false); return; } // not started yet: nothing to show

      const live = open || scored[scored.length - 1];
      const sig = scored.map((m) => `${m.id}:${m.firstScore}-${m.secondScore}`).join('|');
      const moved = lastSig !== '' && sig !== lastSig;
      glanceEl = null;
      const header = updateHeader(
        live.firstScore, live.secondScore,
        moved && prevLive && prevLive.a !== live.firstScore,
        moved && prevLive && prevLive.b !== live.secondScore,
        live.map && live.map.name
      );
      for (const m of scored) updateMapCard(m.map.name, m.firstScore, m.secondScore, header, moved);
      prevLive = { a: live.firstScore, b: live.secondScore };

      // The page may still be drawing right after the redirect: look again soon; if the header never shows up, say so
      noHeader = header ? 0 : noHeader + 1;
      if (noHeader >= 8) {
        setIssue(true);
        if (!warnedHeader) { warnedHeader = true; console.warn('[AutoQueue] Score sync: the score header was not found on this page'); }
      } else if (header) {
        setIssue(false);
      }

      if (sig !== lastSig) {
        lastSig = sig;
        console.log(`[AutoQueue] Score updated: ${live.firstScore} : ${live.secondScore}`);
        if (moved && hudApi) hudApi.scored(glanceEl);
      }
    } catch (err) {
      fails++;
      if (fails >= 3) setIssue(true);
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
  const small = window.innerWidth < 900 || window.innerHeight < 620;
  return small ? Math.max(0.78, +(base - 0.12).toFixed(2)) : base;
};
const SKINS = ['carbon', 'liquid', 'minimal'];
const WHEEL_LAYOUTS = ['wheel', 'tokens']; // settings wheel: arc | text row

const DEFAULTS = {
  enabled: true,     // bot on/off, persisted across refreshes
  joinTimeoutMin: 1,  // stop the bot if it can't get into the queue in this many minutes (0 = off)
  autoReady: true,
  readyLate: false,   // false = click Ready Up instantly, true = wait until ~10s are left
  size: 'S',
  skin: 'liquid',     // HUD look: 'carbon' | 'liquid' | 'minimal'
  wheelLayout: 'wheel', // settings wheel layout: 'wheel' (arc) | 'tokens' (text row)
  effects: 'full',    // 'full' | 'lite' (lite = no blur/grain/heavy animations)
  score: true,        // live score sync on match pages
  welcomed: false,    // the first-run welcome card was dismissed
};

// Colour tokens: every status / ring / sweep colour lives here, so one edit retunes the whole HUD
const STATE = {
  off: '#ef4444',        // banned / left queue / timed out, urgent countdown, power-down tone
  paused: '#94a3b8',     // paused by you: neutral, not an error
  standby: '#94a3b8',    // bot on, waiting for the Play button (also the Play hub)
  standbyTone: '#22c55e',// the eye's tone while STANDBY
  joining: '#eab308',    // clicking Play, manual ready-up, amber stage of the ring
  queue: '#38bdf8',      // in queue, full stage of the ring
  readied: '#22c55e',    // readied up, match finished
  waiting: '#2dd4bf',    // waiting on other players
  elsewhere: '#64748b',  // another tab owns Play
  match: '#a78bfa',      // match page phases
  boot: '#4ade80',       // boot-up sweep
  stop: '#94a3b8',       // power-down pulse: neutral slate (red is only for real errors)
  score: '#facc15',      // a round was scored
};

// Real damped springs as CSS linear() easing (falls back to a bezier where unsupported)
function springCurve(c, w, n = 28) {
  const pts = Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    return i === 0 ? 0 : i === n ? 1 : +(1 - Math.exp(-c * t) * Math.cos(w * t)).toFixed(3);
  });
  return `linear(${pts.join(', ')})`;
}
const HAS_LINEAR = typeof CSS !== 'undefined' && CSS.supports('animation-timing-function', 'linear(0, 1)');
const SPRING = HAS_LINEAR ? springCurve(7, 10) : 'cubic-bezier(.34,1.56,.64,1)';
const SPRING_SOFT = HAS_LINEAR ? springCurve(8, 8) : 'cubic-bezier(.34,1.3,.64,1)';

// Registered custom properties: the wheel icons sweep out along an arc and the Liquid highlight glides toward the cursor.
// Chromium only; elsewhere the icons slide in straight and the highlight stays put.
const PROPS_OK = (() => {
  try {
    if (!CSS.supports('translate', 'calc(cos(10deg) * 1px)')) return false;
    const reg = (name, syntax, initialValue, inherits) => {
      try { CSS.registerProperty({ name, syntax, inherits, initialValue }); } catch (err) { /* already registered */ }
    };
    reg('--ca', '<angle>', '0deg', false);
    reg('--cr', '<length>', '0px', false);
    reg('--hx', '<percentage>', '18%', true);
    reg('--hy', '<percentage>', '-12%', true);
    return true;
  } catch (err) {
    return false;
  }
})();

const BASE_TRANSITION = `opacity 0.3s ease, translate 0.2s ease, box-shadow 0.3s ease, width 0.45s ${SPRING_SOFT}, filter 0.3s ease, bottom 0.2s ease, border-color 0.3s ease, transform 0.35s ${SPRING}, border-radius 0.3s ease, backdrop-filter 0.3s ease, --hx 0.3s ease-out, --hy 0.3s ease-out`;
const TICKS = 15;     // segments in the reactor ring (join-timeout countdown)
const TICK_W = 1.5;   // tick thickness in ring units

// --- State ---
let settings = { ...DEFAULTS };
let isBotEnabled = DEFAULTS.enabled;
let isAutoReadyEnabled = DEFAULTS.autoReady;
const CLICK_MS = 250;   // fixed gap between Play clicks (350 was too slow to get into the queue)
const READY_WINDOW_S = 30, READY_LEFT_S = 10; // the site gives 30s to ready up; late mode clicks when this many seconds are left
let readyLeft = null;   // seconds left in the Ready Up window (the site's own countdown, stopwatch as fallback); null when no modal
let readySince = 0;                           // when the Ready Up button first showed (fallback if the countdown can't be read)
let lastClickTime = 0;
let hasClickedReadyUp = false;
const REQUEUE_MS = 30000; // no Play clicks for this long after someone fails to ready up (site shows Play again after ~10-15s; 45000 if still clicking too early)
let placedSeen = false;   // the "placed back in the queue" toast was showing on the previous tick
let requeueUntil = 0;     // no Play clicks before this time
let joinDeadline = null;  // timestamp when the join timeout stops the bot
let leftQueueSeen = false;
let banCount = 0;
let pauseReason = null;   // true after an auto-pause: the HUD stays open as the pill (with the reason caption) until you tap the eye or the pill

let currentStatus = { text: 'PAUSED', color: STATE.paused };

let renderToggleState = null;
let hudApi = null;
let hudAbort = null;

// True when the HUD should show as the small pill / orb (always, once the welcome card is dismissed)
function collapsed() {
  return settings.welcomed; // after the welcome card the HUD is only ever the small eye / pill
}

const CLICKABLE = 'button, div[role="button"], a';
const BAN_PHRASE = 'banned from playing in queues';

// Corner insets: the right side has a site button, so leave just enough room for it
const DOCK_PAD = { right: 72, bottom: 24 };
const TIP_GAP = 36; // extra room beside the site's open right toolbar so its tooltips stay visible
const edgeR = (panelR) => Math.max(DOCK_PAD.right, panelR ? panelR + 14 + TIP_GAP : 0);
const GLIDE = 'cubic-bezier(.22,1,.36,1)'; // smooth decelerate, no overshoot (drop, dodging side panels)

// Every status in one place: colour, pill label, plain-English subline, eye face, status icon, and whether the loop should run fast
const STATE_BASE = { color: STATE.match, sub: 'Match in progress', eye: 'idle', glyph: '', fast: false };
const STATES = {
  'PAUSED': { color: STATE.paused, sub: 'Tap to start · hold for settings' },
  'STANDBY': { color: STATE.standby, sub: 'Waiting for the Play button', fast: true },
  'JOINING QUEUE...': { color: STATE.joining, label: 'JOINING...', glyph: 'spin', fast: true, sub: 'Clicking Play for you' },
  'REQUEUEING': { color: STATE.queue, eye: 'radar', fast: true, sub: 'Somebody did not ready up · Play is held until the timer ends' },
  'IN QUEUE': { color: STATE.queue, label: 'IN QUEUE...', eye: 'radar', sub: () => (isAutoReadyEnabled ? 'Searching · auto-ready is on' : 'Searching · you press Ready') },
  'READY UP (MANUAL)': { color: STATE.joining, label: 'READY UP!', eye: 'wide', fast: true, sub: 'Click Ready Up yourself' },
  'READIED UP': { color: STATE.readied, eye: 'happy', glyph: '✓', fast: true, sub: 'Ready clicked for you' },
  'WAITING ON PLAYERS': { color: STATE.waiting, label: 'WAITING', glyph: 'spin', sub: 'Waiting for the others' },
  'READY AT 10S': { color: STATE.joining, label: 'READY AT 10S', glyph: 'spin', fast: true, sub: 'Will click Ready Up with about 10s left' },
  'ACTIVE ELSEWHERE': { color: STATE.elsewhere, label: 'ELSEWHERE', eye: 'away', sub: 'Another tab clicks Play · tap the eye to take over' },
  'PLAY HUB': { color: STATE.standby, sub: 'Pick a queue · bot ignores this page' },
  'MAP VETO': { eye: 'scan' },
  'PICKING PLAYERS': { label: 'PICKING', eye: 'scan' },
  'SERVER VOTE': { eye: 'scan' },
  'MATCH FINISHED': { color: STATE.readied, label: 'FINISHED', glyph: '✓', sub: 'This match is over' },
  'BANNED (PAUSED)': { color: STATE.off, label: 'BANNED', sub: 'The site says you are banned' },
  'LEFT QUEUE (PAUSED)': { color: STATE.off, label: 'LEFT QUEUE', sub: 'You left the queue' },
  'JOIN TIMEOUT (PAUSED)': { color: STATE.off, label: 'TIMED OUT', sub: 'Could not get in in time' },
};
const stateOf = (text) => ({ ...STATE_BASE, ...STATES[text] });

// Match page phases, checked in order (first text match wins)
const MATCH_PHASES = [
  ['REJOIN QUEUE', 'MATCH FINISHED'],
  ['MAP VETO', 'MAP VETO'],
  ['MAP SELECT', 'MAP VETO'],
  ['PLAYER PICKER', 'PICKING PLAYERS'],
  ['LOCATION PICKER', 'SERVER VOTE']
];

// Inline SVG icons (stroke = currentColor)
const ICONS = {};
ICONS.drop = '<path d="M12 2.7l5.7 5.7a8 8 0 1 1-11.4 0z"/>';
ICONS.size = '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>';
ICONS.check = '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16 9.5"/>';
ICONS.timer = '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M9.5 2h5"/>';
ICONS.trophy = '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>';
ICONS.layout = '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>';
ICONS.tap = '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/>';
ICONS.hold = '<circle cx="12" cy="12" r="8" opacity=".35"/><path d="M12 4a8 8 0 0 1 8 8"/><circle cx="12" cy="12" r="1.5"/>';
ICONS.mouse = '<rect x="7" y="3" width="10" height="18" rx="5"/><path d="M12 3v7"/>';
const svgIcon = (inner) => `<svg viewBox="0 0 24 24" aria-hidden="true">${inner.replace(/<(path|circle)/g, '<$1 pathLength="1"')}</svg>`;

// Film grain: tiny tiled SVG noise (percent-encoded data URI)
const GRAIN = (() => {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 96;
    const g = c.getContext('2d');
    const img = g.createImageData(96, 96);
    for (let k = 0; k < img.data.length; k += 4) {
      img.data[k] = img.data[k + 1] = img.data[k + 2] = 255;
      img.data[k + 3] = Math.random() * Math.random() * 14; // squared noise: mostly faint, a few brighter specks
    }
    g.putImageData(img, 0, 0);
    return `url("${c.toDataURL('image/png')}")`;
  } catch (err) {
    return 'linear-gradient(transparent,transparent)';
  }
})();

// HUD stylesheet (lives inside the Shadow DOM, so site CSS can't touch it and vice versa)
const HUD_CSS = `
*{box-sizing:border-box}
[hidden]{display:none!important}
button{font:inherit;color:inherit;background:none;border:none;padding:0;cursor:pointer;
  transition:transform .35s ${SPRING},translate .15s ease,background-color .15s ease,border-color .15s ease,color .15s ease,filter .15s ease,box-shadow .15s ease}
button:active{transform:scale(.96);transition-duration:.08s}
.rb:active,.sb:active{transform:scale(.95)}
button:focus-visible{outline:2px solid var(--ac,var(--tone));outline-offset:3px;box-shadow:0 0 0 6px color-mix(in srgb,var(--ac,var(--tone)) 22%,transparent)}
.rb:focus-visible,.sb:focus-visible{box-shadow:0 6px 16px rgba(0,0,0,.42),0 0 0 6px color-mix(in srgb,var(--ac,var(--tone)) 22%,transparent)}
.num{font-variant-numeric:tabular-nums;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:800;font-size:12px}

.hud{--tone:#ef4444;--hl:rgba(255,255,255,.12);--r:28px;position:fixed;z-index:9999999;width:250px;overflow:hidden;
  background:${GRAIN},linear-gradient(180deg,rgba(255,255,255,.05),rgba(255,255,255,0) 45%),rgba(13,17,23,.95);backdrop-filter:blur(12px) saturate(1.5);
  border:1px solid rgba(255,255,255,.1);border-radius:var(--r);
  box-shadow:inset 0 1px 0 var(--hl),var(--pin,inset 0 0 0 0 transparent),0 2px 6px rgba(0,0,0,.35),var(--sx,0px) calc(12px + var(--lift,0) * 6px) calc(32px + var(--lift,0) * 10px) rgba(0,0,0,.6);
  font:12px Inter,-apple-system,system-ui,sans-serif;color:#e2e8f0;user-select:none;
  transition:${BASE_TRANSITION}}

/* cursor is on the site's side toolbar next to the HUD: step aside so the site's tooltips are readable */
.hud.ghost{opacity:0!important;pointer-events:none!important}
.hud.run{--hl:color-mix(in srgb,var(--tone) 55%,transparent)}
/* hover lift (class set from JS so the 2px rise can't flicker at the bottom edge) and press-in depth while the eye is held */
.hud.lift{--lift:1;translate:0 -2px}
.hud.press{--lift:0;--hl:rgba(255,255,255,.04);--pin:inset 0 3px 9px rgba(0,0,0,.55);translate:0 1px}


/* header: the eye is the whole HUD */
.hdr{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:30px 10px 12px;transition:padding .28s ease}
.ring{position:relative;display:flex;flex-shrink:0;width:88px;height:88px;cursor:pointer;transition:width .35s ${SPRING_SOFT},height .35s ${SPRING_SOFT}}
.ring svg{width:100%;height:100%;overflow:visible}
.ring:focus-visible{outline:2px solid var(--ac,var(--tone));outline-offset:4px;border-radius:50%;box-shadow:0 0 0 7px color-mix(in srgb,var(--ac,var(--tone)) 22%,transparent)}
.tick{stroke:rgba(255,255,255,.14);stroke-width:${TICK_W};stroke-linecap:round;transition:stroke .25s ease,filter .25s ease}
.tick.lit{filter:drop-shadow(0 0 3px var(--rc,#38bdf8))}
.halo{fill:none;stroke:var(--tone);stroke-width:1;opacity:.3;transition:stroke .3s ease}
.ping{fill:none;stroke:var(--tone);stroke-width:1.5;opacity:0;transform-box:fill-box;transform-origin:center}

/* crosshair: the dot follows the cursor */
.lid{transform-box:fill-box;transform-origin:center;transition:translate .14s ease-out}
.pgroup{transition:transform .14s ease-out}
.ring.slow .pgroup{transition:transform .7s ease-in-out}
.ring.slow .lid{transition:translate .7s ease-in-out}
.ring.slow .halo{transition:stroke .3s ease,opacity .3s ease,transform .3s ease,translate .7s ease-in-out}
.pupil{stroke:none;transform-box:fill-box;transform-origin:center;transition:fill .3s ease,opacity .25s ease}
/* last 10s of the join timeout: the dot gives way to a big countdown digit */
.count{font:900 10px ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;fill:var(--rc,var(--tone));text-anchor:middle;dominant-baseline:central;
  paint-order:stroke;stroke:rgba(8,12,20,.85);stroke-width:2.2px;stroke-linejoin:round;
  transform-box:fill-box;transform-origin:center;opacity:0;pointer-events:none;transition:opacity .2s ease}
.hud.counting .count{opacity:1}
.hud.counting .pupil{visibility:hidden}

.status{flex:none;width:100%;min-width:0;display:flex;align-items:center;justify-content:center;gap:6px;text-align:center}
.txt{min-width:0;max-width:100%;display:flex;flex-direction:column;justify-content:center;align-items:center}
.stext{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font:800 12px ui-monospace,SFMono-Regular,Menlo,monospace;text-transform:uppercase;letter-spacing:.12em;color:var(--tone);transition:color .3s ease,text-shadow .3s ease}
.ssub{min-width:0;max-width:100%;margin-top:3px;white-space:normal;text-align:center;
  font:600 12px/1.3 Inter,-apple-system,system-ui,sans-serif;letter-spacing:.2px;color:#cbd5e1}
.min .ssub{display:none}
/* dark scrim behind the status text on the see-through Liquid skin; its strength follows the page behind the HUD (--sa) */
.hud[data-skin=liquid] .txt{position:relative;isolation:isolate}
.hud[data-skin=liquid] .txt::before{content:'';position:absolute;inset:-3px -9px;z-index:-1;border-radius:9px;background:rgba(8,12,22,var(--sa,.3));transition:background-color .4s ease;pointer-events:none}
.hud.run .stext{text-shadow:0 0 8px color-mix(in srgb,var(--tone) 60%,transparent)}
.hx{display:none}
.min .hx{display:inline-block}
.hx.num{min-width:38px;text-align:right}
.tag{flex-shrink:0;font-size:12px;font-weight:800;padding:1px 5px;border-radius:4px;
  color:#4ade80;background:rgba(34,197,94,.2);border:1px solid rgba(34,197,94,.4)}
.reset:active{box-shadow:inset 0 2px 4px rgba(0,0,0,.45)}

/* orb: paused + collapsed = just the ring */
.hud.orb .status,.hud.orb .hx{display:none}
.hud.orb[data-skin]{--r:999px}

/* body */
.body{width:248px;display:grid;grid-template-rows:1fr;padding:10px 12px;overflow:hidden;
  transition:grid-template-rows .32s cubic-bezier(.2,.8,.2,1),opacity .2s ease,padding .32s cubic-bezier(.2,.8,.2,1),visibility .32s}
.bin{min-height:0;overflow:hidden;display:flex;flex-direction:column;gap:10px}
.min .body{grid-template-rows:0fr;opacity:0;visibility:hidden;padding-top:0;padding-bottom:0}
.acts{display:flex;gap:6px}
.reset{flex:1;display:flex;align-items:center;justify-content:center;min-height:32px;padding:0;font-size:12px;font-weight:800;letter-spacing:.5px;color:#cbd5e1;
  border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);border-radius:6px;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.14),inset 0 -1px 0 rgba(0,0,0,.3)}
.reset:hover{border-color:#ef4444;color:#ef4444}
.reset.pop:hover{border-color:var(--ac);color:var(--ac)}

.tip{position:fixed;left:0;top:0;z-index:10000000;max-width:240px;padding:6px 10px;border-radius:10px;white-space:pre-line;
  --tb:#0e131c;--tbd:rgba(255,255,255,.16);background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,0) 60%),var(--tb);border:1px solid var(--tbd);
  box-shadow:0 6px 16px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.14);
  color:#dbe4f0;font:600 12px/1.35 Inter,-apple-system,system-ui,sans-serif;
  pointer-events:none;opacity:0;visibility:hidden;transform:scale(.92);transform-origin:var(--ax,50%) 100%;
  transition:opacity .14s ease,transform .22s cubic-bezier(.22,1,.36,1)}
.tip.below{transform-origin:var(--ax,50%) 0}
.tip.free{transform-origin:50% 50%}
.tip.free::after{display:none}
.tip.show{opacity:1;visibility:visible;transform:none}
.tip::after{content:'';position:absolute;left:var(--ax,50%);width:8px;height:8px;background:var(--tb);border:1px solid var(--tbd);transform:translateX(-50%) rotate(45deg)}
.tip:not(.below)::after{bottom:-5px;border-top:0;border-left:0}
.tip.below::after{top:-5px;border-bottom:0;border-right:0}
/* Undo pill after Reset: same surface as the wheel buttons and tooltips */
.undo{position:fixed;left:0;top:0;z-index:10000000;display:flex;align-items:center;gap:10px;padding:6px 6px 6px 12px;border-radius:12px;
  background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,0) 60%),#0e131c;border:1px solid rgba(255,255,255,.16);
  box-shadow:0 6px 16px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.14);
  color:#dbe4f0;font:600 12px/1.35 Inter,-apple-system,system-ui,sans-serif;white-space:nowrap;
  opacity:0;visibility:hidden;translate:0 6px;transition:opacity .18s ease,translate .28s cubic-bezier(.22,1,.36,1),visibility .28s}
.undo.show{opacity:1;visibility:visible;translate:0 0}
.undo button{padding:5px 10px;border-radius:8px;font:800 11px/1 Inter,-apple-system,system-ui,sans-serif;letter-spacing:.08em;color:var(--ac,#7dd3fc);background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.16)}
.undo button:hover{background:rgba(255,255,255,.14)}
.hud.alert .status{cursor:pointer}

/* skins: the plain glass look above is the base; carbon / liquid / flat override it */
.hud[data-skin=carbon]{background:repeating-linear-gradient(45deg,rgba(255,255,255,.035) 0 2px,transparent 2px 6px),#0b0d10;
  backdrop-filter:none;border-color:rgba(255,255,255,.14)}
/* liquid: calm frosted glass. A soft blur and a steady slate tint, so the page behind the HUD only shows as a gentle haze
   (never its own colours). The tint strength (--ga) still follows how light or dark the page is (data-bd = dark / mid / light) */
.hud[data-skin=liquid]{--ac:#7dd3fc;--ga:.55;--sa:.3;
  background:linear-gradient(135deg,rgba(255,255,255,.12),rgba(255,255,255,.03) 45%,rgba(255,255,255,.06));
  backdrop-filter:blur(18px) saturate(.9);border-color:rgba(255,255,255,.22);
  box-shadow:inset 0 1px 1px rgba(255,255,255,.4),inset 0 -1px 1px rgba(255,255,255,.1),var(--pin,inset 0 0 0 0 transparent),0 2px 6px rgba(0,0,0,.25),var(--sx,0px) calc(14px + var(--lift,0) * 6px) calc(36px + var(--lift,0) * 10px) rgba(0,0,0,.4)}
.hud[data-skin=liquid][data-bd=dark]{--ga:.45;--sa:.15}
.hud[data-skin=liquid][data-bd=light]{--ga:.75;--sa:.5}
.hud[data-skin=liquid]::before{content:'';position:absolute;inset:0;z-index:-1;border-radius:inherit;pointer-events:none;background:rgb(40,52,72);opacity:var(--ga,.3);transition:opacity .4s ease}
.hud[data-skin=liquid]::after{content:'';position:absolute;inset:0;border-radius:inherit;pointer-events:none;mix-blend-mode:screen;opacity:.4;transition:opacity .15s ease;
  background:radial-gradient(130% 70% at var(--hx,18%) var(--hy,-12%),rgba(255,255,255,.4),transparent 55%)}
.hud[data-skin=liquid].press::after{opacity:.2}
.hud[data-skin=liquid] .stext{font-weight:900;letter-spacing:.1em;text-shadow:0 1px 3px rgba(0,0,0,.55)}
.hud[data-skin=liquid] .ssub{color:#e2e8f0;text-shadow:0 1px 2px rgba(0,0,0,.5)}
.hud[data-skin=liquid] .tick{stroke:rgba(255,255,255,.3)}

.inner{width:100%}



/* accent colour per skin */
.hud:not([data-skin=liquid]){--ac:#38bdf8}
.hud[data-skin=carbon]{--ac:#fbbf24}

/* halo on hover, skin text weights */
.halo{transform-box:fill-box;transform-origin:center;transition:stroke .3s ease,opacity .3s ease,transform .3s ease,translate .14s ease-out}
.hud:hover .halo{opacity:.7;transform:scale(1.25)}
.hud[data-skin=carbon] .stext{font-weight:900;letter-spacing:.06em}
.hud[data-skin=carbon] .tick{stroke-linecap:butt}
.reset{border-radius:max(3px,calc(var(--r) - 6px))}


/* the eye is the whole HUD: tap it to start/stop, hold it for quick settings */
.meta{display:contents}
.hud.min .meta{display:flex;align-items:center;justify-content:center;gap:6px}
.hud.orb .meta{display:none}
.hud.min .meta .hx{position:static;left:auto;top:auto;transform:none;min-width:0;padding:0;border:0;background:none;font-size:12px;letter-spacing:.1em;font-weight:800}
.hud.min .meta .tag:not([hidden])+.hx::before{content:'·';margin-right:6px;color:#94a3b8;opacity:.6}
.hud:not(.min) .hx{display:inline-block;position:absolute;top:11px}
.hud .hx.tag{left:12px}
.hud .hx.num{left:50%;min-width:0;transform:translateX(-50%);text-align:center}
.hud.orb .hdr{padding:8px}
.hud.orb{--r:999px}

/* collapsed core: shrink the eye so the idle HUD stays out of the way (hover/open size is unchanged) */
.hud.min .ring{width:40px;height:40px}
.hud.min .hdr{padding:8px 10px 10px;gap:2px}
.hud.min .stext{font-size:12px}

/* open core HUD: the Auto-Ready chip already shows the state, so the AUTO tag is only for the collapsed pill */
.hud:not(.min) .hx.tag{display:none}

/* ================= eye faces and the wheel ================= */

/* faces: scanning (veto / pick / vote) sweeps the dot, looking away (other tab) nudges it aside */
.hud[data-eye=away] .pgroup{transform:translate(2.3px,-.9px)!important}
.hud[data-eye=scan] .pupil{animation:aq-radar 1.3s ease-in-out infinite}
@keyframes aq-radar{0%,100%{translate:-2.7px 0}50%{translate:2.7px 0}}
.hud.lite .pupil{animation:none!important}

/* radial quick settings around the eye (core layout): right-click or long-press the eye */
.rad{position:absolute;inset:0;pointer-events:none;z-index:3}
.rb{position:absolute;left:50%;top:50%;width:32px;height:32px;margin:-16px 0 0 -16px;display:flex;align-items:center;justify-content:center;
  border-radius:50%;color:#dbe4f0;background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,0) 60%),rgba(14,19,28,.92);border:1px solid rgba(255,255,255,.12);
  box-shadow:0 6px 16px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.14);
  translate:0 0;scale:.6;opacity:0;visibility:hidden;pointer-events:none;
  transition:translate .32s cubic-bezier(.22,1,.36,1),scale .32s cubic-bezier(.22,1,.36,1),opacity .18s ease,visibility .32s,background-color .18s ease,border-color .18s ease,color .18s ease}
.rb::before{content:'';position:absolute;inset:-7px;border-radius:50%}
.rv{position:absolute;left:50%;top:50%;translate:calc(-50% + var(--lx,0) * (50% + 22px)) calc(-50% + var(--ly,1) * (50% + 20px));white-space:nowrap;pointer-events:none;
  font:700 12px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.03em;color:#cbd5e1;
  text-shadow:0 1px 2px rgba(0,0,0,.95),0 0 6px rgba(0,0,0,.85)}
.rb.on .rv{color:#4ade80}
.rb:hover .rv,.rb.aim .rv,.rb.parent .rv{color:var(--ac)}
.rb svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.hud.rad-open .rb{translate:var(--x) var(--y);scale:calc(1 + var(--prox,0) * .1);opacity:1;visibility:visible;pointer-events:auto;transition-delay:calc(var(--i) * 18ms)}
.rb:hover{background:linear-gradient(180deg,rgba(255,255,255,.1),rgba(255,255,255,0) 60%),color-mix(in srgb,var(--ac) 22%,rgba(14,19,28,.94));border-color:color-mix(in srgb,var(--ac) 70%,transparent);color:var(--ac)}
/* weapon wheel: while you hold and flick, the icon you are pointing at lights up a little */
.hud .rb.aim{background:linear-gradient(180deg,rgba(255,255,255,.1),rgba(255,255,255,0) 60%),color-mix(in srgb,var(--ac) 22%,rgba(14,19,28,.94));border-color:color-mix(in srgb,var(--ac) 70%,transparent);color:var(--ac)}
.hud.rad-open .rb.aim{scale:1.1;transition-delay:0s}
.hud .rb.on,.hud .rb.on:hover,.hud .rb.on.aim{color:#4ade80;border-color:rgba(74,222,128,.7);background:linear-gradient(180deg,rgba(255,255,255,.1),rgba(255,255,255,0) 60%),rgba(34,197,94,.3)}
.hud .rb.off{color:#94a3b8}
.hud .rb.off:hover,.hud .rb.off.aim{color:var(--ac)}
.hud.rad-open .status,.hud.rad-open .hx{opacity:.12;pointer-events:none}
.status,.hx{transition:opacity .2s ease}

/* sub-rings: an icon with options (speed, skin, size, effects) fans a second ring of choices out past the first.
   The HUD stops clipping while the ring is open so the choices can reach past its edge. */
.hud.rad-open{overflow:visible}
.sb{position:absolute;left:50%;top:50%;min-width:38px;height:28px;padding:0 5px;display:flex;align-items:center;justify-content:center;
  border-radius:14px;color:#dbe4f0;background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,0) 60%),rgba(14,19,28,.94);border:1px solid rgba(255,255,255,.12);
  box-shadow:0 6px 16px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.14);
  font:700 12px/1 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;
  translate:calc(var(--px) - 50%) calc(var(--py) - 50%);scale:.6;opacity:0;visibility:hidden;pointer-events:none;
  transition:translate .3s cubic-bezier(.22,1,.36,1),scale .3s cubic-bezier(.22,1,.36,1),opacity .16s ease,visibility .3s,border-color .18s ease,color .18s ease,background-color .18s ease}
.sb::before{content:'';position:absolute;inset:-6px;border-radius:20px}
.sb.sw{font-size:0;width:28px;min-width:0;padding:0;height:28px;border-radius:50%}
.sb.sw::before{border-radius:50%}
.sb.sw.cur::after{content:'';position:absolute;width:8px;height:4px;left:50%;top:50%;margin:-4px 0 0 -4px;border-left:2px solid #fff;border-bottom:2px solid #fff;rotate:-45deg;filter:drop-shadow(0 0 2px rgba(0,0,0,.8))}
.hud.rad-open .sb.shown{translate:calc(var(--x) - 50%) calc(var(--y) - 50%);scale:1;opacity:1;visibility:visible;pointer-events:auto;transition-delay:calc(var(--j) * 20ms)}
.sb:hover,.sb.aim{border-color:color-mix(in srgb,var(--ac) 70%,transparent);color:var(--ac)}
.hud.rad-open .sb.shown.aim{scale:1.08;transition-delay:0s}
.sb.cur{color:var(--ac);border-color:var(--ac);background-color:color-mix(in srgb,var(--ac) 20%,rgba(14,19,28,.94))}
.rb.parent{background:color-mix(in srgb,var(--ac) 22%,rgba(14,19,28,.94));border-color:color-mix(in srgb,var(--ac) 70%,transparent);color:var(--ac)}

/* detached chip: collapsed + active = the ring floats on its own round dial, a small label chip sits under it (no pill) */
.chip{display:contents}
.hud.min:not(.orb)[data-skin]{--chipbg:rgba(13,17,23,.94);--chipbd:rgba(255,255,255,.14);background:none!important;backdrop-filter:none!important;border-color:transparent!important;box-shadow:none!important;overflow:visible}
.hud.min:not(.orb)[data-skin=liquid]{--chipbg:rgba(30,40,58,.94)}
.hud.min:not(.orb)[data-skin=carbon]{--chipbg:#0b0d10}
.hud.min:not(.orb)[data-skin=minimal]{--chipbg:#0f1319}
.hud.min:not(.orb)[data-skin=liquid]::before,.hud.min:not(.orb)[data-skin=liquid]::after{display:none}
.hud.min:not(.orb) .hdr{display:flex;flex-direction:column;align-items:center;justify-content:flex-start;gap:6px;padding:4px 0 0}
.hud.min:not(.orb) .ring{width:56px;height:56px;border-radius:50%;background:var(--chipbg);border:1px solid var(--chipbd);box-shadow:0 4px 14px rgba(0,0,0,.45);transition:width .35s ${SPRING_SOFT},height .35s ${SPRING_SOFT},border-color .3s ease}
.hud.min:not(.orb) .chip{display:flex;flex-direction:column;align-items:center;gap:0;max-width:100%;padding:0}
.hud.run:not(.orb) .ring,.hud.alert:not(.orb) .ring{border-color:color-mix(in srgb,var(--tone) 55%,rgba(255,255,255,.14))}
/* no box: the label sits on the page with a soft shadow and a thin line in the state colour under it */
.hud.min:not(.orb) .status{position:relative;width:auto;justify-content:center;text-align:center;padding-bottom:5px}
.hud.min:not(.orb) .status::after{content:'';position:absolute;left:0;right:0;bottom:0;height:2px;border-radius:1px;background:var(--tone);transition:background-color .3s ease}
.hud.min:not(.orb) .stext,.hud.min:not(.orb) .hx{text-shadow:0 1px 3px rgba(0,0,0,.9),0 0 8px color-mix(in srgb,var(--tone) 45%,transparent)}
.hud.min:not(.orb) .txt{align-items:center}
.hud.min:not(.orb) .meta{display:flex;justify-content:center;margin-top:3px;max-height:24px;overflow:hidden;transition:max-height .25s cubic-bezier(.22,1,.36,1),margin-top .25s cubic-bezier(.22,1,.36,1),opacity .2s ease}
/* nothing under the label (no AUTO tag, no clock): drop the row so the chip is just the label */
.hud.min:not(.orb) .meta:not(:has(.hx:not([hidden]))){max-height:0;margin-top:0;opacity:0}
.hud.orb .chip{display:none}
/* outer arc: drains smoothly with the join timeout / Ready Up window (fills during the re-queue wait); only on the collapsed HUD */
.tmo{fill:none;stroke:var(--rc,var(--tone));stroke-width:1.1;stroke-linecap:round;stroke-dasharray:0 100;opacity:0;pointer-events:none;transition:stroke-dasharray 1s linear,opacity .25s ease,stroke .3s ease}
.hud.min:not(.orb) .tmo.on{opacity:.85}
.meta,.meta .hx,.stext{white-space:nowrap}

/* smooth sideways glide when the HUD dodges a site panel or snaps to a corner */
.hud.glide{transition:${BASE_TRANSITION},left .45s ${GLIDE},right .45s ${GLIDE}}

/* Lite effects: no blur or grain; lighter on slower GPUs */
.hud.lite{backdrop-filter:none!important;background:rgba(13,17,23,.97)!important}
.hud.lite[data-skin=liquid]{background:rgba(30,40,58,.97)!important}
.hud.lite[data-skin=carbon]{background:#0b0d10!important}
.hud.lite[data-skin=liquid]::before,.hud.lite[data-skin=liquid]::after{display:none!important}

/* hold-to-open arc around the eye */
.holdarc{fill:none;stroke:var(--tone);stroke-width:1.4;stroke-linecap:round;stroke-dasharray:100;stroke-dashoffset:100;opacity:0;pointer-events:none}

/* settings sections: BOT heading + collapsible LOOK */
.shead{display:flex;align-items:center;justify-content:space-between;width:100%;padding:0 2px;font-size:12px;font-weight:800;letter-spacing:.12em;color:#94a3b8;text-align:left}
/* first-run welcome card: stays until you tap GOT IT */
.welcome{display:flex;flex-direction:column;gap:6px;padding:9px 10px;border-radius:10px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.16)}
.wl{display:flex;align-items:flex-start;gap:8px;font:600 12px/1.35 Inter,-apple-system,system-ui,sans-serif;color:#e2e8f0;white-space:normal;transition:opacity .3s ease}
.wi{flex:none;display:flex;margin-top:1px;color:var(--tone);transition:color .3s ease}
.wi svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.wl.done{opacity:.55}
.wl.done .wi{color:#4ade80}
.wl b{color:var(--tone);font-weight:800}

/* skin: flat (minimal): solid, no glow, no grain, no blur */
.hud[data-skin=minimal]{--r:14px;--ac:#94a3b8;background:#0f1319;backdrop-filter:none;border-color:rgba(255,255,255,.12);
  box-shadow:var(--pin,inset 0 0 0 0 transparent),0 calc(6px + var(--lift,0) * 4px) calc(18px + var(--lift,0) * 8px) rgba(0,0,0,.5)}
.hud[data-skin=minimal] .stext{font-weight:700;letter-spacing:.08em;text-shadow:none}
.hud[data-skin=minimal] .tick{stroke:rgba(255,255,255,.2)}
.hud.lite[data-skin=minimal]{background:#0f1319!important}

/* paused orb: wears the chosen skin. A plain dim dial; the crosshair takes the skin accent while you have it paused.
   Hover tints it green, so it reads as "tap to start" */
.hud.orb .halo{opacity:0!important}
.hud.orb .tick{stroke:rgba(255,255,255,var(--tk,.45))}
.hud[data-bd=mid]{--tk:.6}
.hud[data-bd=light]{--tk:.85}
.hud.orb.calm .ring{--tone:var(--ac)}
.hud.orb .ring:hover{--tone:#4ade80}

/* wheel track (faint arc the icons sit on) and aim ray (eye -> cursor while you hold) */
.ring .track{position:absolute;left:50%;top:50%;width:1px;height:1px;overflow:visible;pointer-events:none}
.track path{fill:none;stroke:rgba(255,255,255,.07);stroke-width:44;stroke-linecap:round;stroke-dasharray:100;stroke-dashoffset:100;opacity:0;
  transition:stroke-dashoffset .45s cubic-bezier(.2,.8,.2,1),opacity .2s ease}
.hud.rad-open .track path{stroke-dashoffset:0;opacity:1}
.hud.sub-open .track path{opacity:.6}
.ray{position:absolute;left:50%;top:50%;width:0;height:1.5px;border-radius:1px;transform-origin:0 50%;pointer-events:none;opacity:0;
  background:linear-gradient(90deg,var(--ac),transparent);transition:opacity .15s ease}
.hud.aiming .ray{opacity:.8}

/* native squircle corners (Chromium 139+) on the small controls; the big glass panel stays a plain rounded rect (faster to paint) */
@supports (corner-shape:squircle){
  .reset{corner-shape:squircle}
}

/* more contrast: stronger borders on the HUD and its controls */
@media (prefers-contrast:more){
  .hud{border-color:rgba(255,255,255,.85)!important}
  .reset{border-color:rgba(255,255,255,.7)!important}
  .rb,.sb{border-color:currentColor!important}
}

.xh{fill:none;stroke:var(--tone);stroke-width:1.1;stroke-linecap:round;transform-box:fill-box;transform-origin:center;transition:stroke .3s ease,scale .3s ease,opacity .25s ease}
.pupil{fill:var(--tone)}
.hud[data-eye=wide] .xh{scale:1.2}
.hud.counting .xh{opacity:.2}

/* wheel icons sweep out along the circle (needs the registered --ca / --cr); the straight slide above is the fallback */
.hud.arc .rb{--ca:calc(var(--ang,0deg) - 55deg);--cr:0px;translate:calc(cos(var(--ca)) * var(--cr)) calc(sin(var(--ca)) * var(--cr));
  transition:--ca .36s cubic-bezier(.22,1,.36,1),--cr .36s cubic-bezier(.22,1,.36,1),scale .32s cubic-bezier(.22,1,.36,1),opacity .18s ease,visibility .32s,background-color .18s ease,border-color .18s ease,color .18s ease}
.hud.arc.rad-open .rb{--ca:var(--ang,0deg);--cr:var(--rad,0px);translate:calc(cos(var(--ca)) * var(--cr)) calc(sin(var(--ca)) * var(--cr));transition-delay:calc(var(--i) * 18ms)}
.hud.arc.rad-open.settled .rb,.hud.arc.rad-open .rb.aim{transition-delay:0s}

/* caption above the HUD: the reason for an auto-pause (until you resume or tap it away), or a short notice */
.cap{position:fixed;left:0;top:0;z-index:10000000;max-width:260px;padding:6px 10px;border-radius:10px;cursor:pointer;
  background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,0) 60%),#0e131c;border:1px solid color-mix(in srgb,var(--cc,#ef4444) 60%,rgba(255,255,255,.12));
  box-shadow:0 6px 16px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.14);
  color:#e2e8f0;font:600 12px/1.35 Inter,-apple-system,system-ui,sans-serif;
  opacity:0;visibility:hidden;translate:0 4px;transition:opacity .18s ease,translate .28s cubic-bezier(.22,1,.36,1),visibility .28s}
.cap.show{opacity:1;visibility:visible;translate:0 0}

/* score sync is struggling: the Score button says so */
.hud .rb.warn{color:#fbbf24;border-color:rgba(251,191,36,.7)}
.rb.warn .rv{color:#fbbf24}

/* round 9 */
.xh{transition:stroke .3s ease,scale .3s ease,opacity .25s ease,rotate .45s ${SPRING}}
.hud:not(.run) .xh{opacity:.6}
.hud[data-eye=radar] .xh{scale:.86}
.hud.spin .xh{animation:aq-spin 3s ease-in forwards}
.hud.counting.spin .xh{opacity:.45}
@keyframes aq-spin{to{rotate:180deg}}
.tick{transition:stroke .25s ease,stroke-width .25s ease,filter .25s ease}
.tick.head{stroke-width:${TICK_W + 0.9};filter:drop-shadow(0 0 5px var(--rc,#38bdf8))}
.count{transition:opacity .2s ease,fill .3s ease}
.hx.num{transition:color .3s ease}
.ring{transition:width .35s ${SPRING_SOFT},height .35s ${SPRING_SOFT},translate .2s ease-out}
.stext{position:relative}
.dots i{font-style:normal;animation:aq-dot 1.2s ease-in-out infinite}
.dots i:nth-child(2){animation-delay:.18s}
.dots i:nth-child(3){animation-delay:.36s}
@keyframes aq-dot{0%,70%,100%{opacity:.25}30%{opacity:1}}
.veil{position:fixed;inset:0;z-index:9999998;pointer-events:none;opacity:0;background:radial-gradient(circle at var(--vx,100%) var(--vy,100%),transparent 120px,rgba(0,0,0,.3) 420px);transition:opacity .3s ease}
.veil.on{opacity:1}
.sb{transition:translate .3s cubic-bezier(.22,1,.36,1),scale .4s ${SPRING},opacity .16s ease,visibility .3s,border-color .18s ease,color .18s ease,background-color .18s ease}
.hud.rad-open .sb.shown.aim{scale:1.12}
.rb svg *{stroke-dasharray:1;stroke-dashoffset:1;transition:stroke-dashoffset .5s ease .1s}
.hud.rad-open .rb svg *{stroke-dashoffset:0}
.rp{position:absolute;inset:0;border-radius:inherit;border:1.5px solid var(--ac);pointer-events:none}
.track path.conn{stroke:var(--ac);stroke-width:1.5}
.track path.div{stroke:rgba(255,255,255,.3);stroke-width:1.5}
.ray::after{content:'';position:absolute;right:-2px;top:50%;width:5px;height:5px;margin-top:-2.5px;border-radius:50%;background:var(--ac)}
.tip svg{width:12px;height:12px;margin:-2px 5px 0 0;vertical-align:middle;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.undo{translate:0 16px;scale:.92;transition:opacity .18s ease,translate .28s cubic-bezier(.22,1,.36,1),scale .28s cubic-bezier(.22,1,.36,1),visibility .28s}
.undo.show{scale:1}
/* undo bar: a thin line drains over the few seconds Undo stays available */
.undo{overflow:hidden}
.udrain{position:absolute;left:12px;right:8px;bottom:0;height:2px;border-radius:1px;background:var(--ac,#7dd3fc);opacity:.7;transform-origin:left;transform:scaleX(0)}
/* wheel closing: the icons fold back one after another, last one first */
.hud:not(.rad-open) .rb{transition-delay:calc((4 - var(--i,0)) * 22ms)}
/* choice ring: a thin ring glides to whichever option is current */
.selring{position:absolute;left:50%;top:50%;width:36px;height:36px;border-radius:50%;border:1.5px solid var(--ac);pointer-events:none;opacity:0;translate:calc(var(--sx,0px) - 50%) calc(var(--sy,0px) - 50%);transition:translate .28s cubic-bezier(.22,1,.36,1),width .2s ease,height .2s ease,opacity .18s ease}
.selring.on{opacity:.9;transition-delay:0s,0s,0s,.22s}
/* centre readout: the aimed setting's name and value, just outside the HUD */
.readout{position:absolute;left:50%;translate:-50% 0;white-space:nowrap;pointer-events:none;z-index:4;font:700 12px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.06em;color:var(--ac,#7dd3fc);text-shadow:0 1px 2px rgba(0,0,0,.95),0 0 8px rgba(0,0,0,.85);opacity:0;transition:opacity .15s ease}
.hud.rad-open .readout.on{opacity:1}
/* ---------- settings wheel: glow and the layouts ---------- */
/* on / off: an enabled setting glows green, a disabled one goes quiet */
.hud .rb.on{box-shadow:0 6px 16px rgba(0,0,0,.42),0 0 10px rgba(74,222,128,.38),inset 0 1px 0 rgba(255,255,255,.14)}
.hud .rb.off{color:#64748b;border-color:rgba(255,255,255,.08)}
.hud .rb.off:hover,.hud .rb.off.aim{border-color:color-mix(in srgb,var(--ac) 70%,transparent)}
/* the arc layout keeps the faint track; every other layout hides it (only the rail to the choices stays) */
.hud:not([data-wl=wheel]) .track path:not(.conn){display:none}
/* text row: icon + value as plain text under the HUD, the one you aim at is underlined */
.hud[data-wl=tokens] .rb{width:auto;height:22px;margin:-11px 0 0 0;padding:0 6px;gap:5px;border-radius:5px;color:#dbe4f0;background:none!important;border-color:transparent!important;box-shadow:none!important;text-shadow:0 1px 3px rgba(0,0,0,.95)}
.hud[data-wl=tokens] .rb svg{width:12px;height:12px}
.hud[data-wl=tokens] .rb{display:inline-flex;align-items:center;justify-content:center}
.hud[data-wl=tokens] .rv{position:static;translate:none;font-size:12px;line-height:12px;color:#e2e8f0}
.hud[data-wl=tokens] .rb.on{color:#4ade80}
/* soft lift on aim: the token rises 1px and its text brightens (no box, no glow) */
.hud[data-wl=tokens].arc.rad-open .rb:hover,.hud[data-wl=tokens].arc.rad-open .rb.aim,.hud[data-wl=tokens].arc.rad-open .rb.parent{translate:var(--x) calc(var(--y) - 1px);transition-delay:0s}
.hud[data-wl=tokens] .rb:not(.on):hover,.hud[data-wl=tokens] .rb:not(.on).aim,.hud[data-wl=tokens] .rb:not(.on).parent{color:#fff}
.hud[data-wl=tokens].arc.rad-open .rb{translate:var(--x) var(--y);transition-delay:calc(var(--i) * 18ms)}
/* text row rail: a frosted bar behind the tokens. It draws out from the eye, fades at both ends, has hairline dividers
   and one thin accent line that glides under the token you aim at */
.trail{position:absolute;left:50%;top:50%;height:30px;border-radius:15px;pointer-events:none;opacity:0;
  background:linear-gradient(180deg,rgba(255,255,255,.1),rgba(255,255,255,.04)),rgba(8,12,20,.28);
  -webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);
  -webkit-mask-image:linear-gradient(90deg,transparent 0,#000 22px,#000 calc(100% - 22px),transparent 100%);mask-image:linear-gradient(90deg,transparent 0,#000 22px,#000 calc(100% - 22px),transparent 100%);
  clip-path:inset(0 var(--cr,0px) 0 var(--cl,0px) round 15px);
  transition:clip-path .45s cubic-bezier(.2,.8,.2,1),opacity .2s ease}
.hud[data-wl=tokens].rad-open .trail{opacity:1;clip-path:inset(0 0 0 0 round 15px)}
.trail .tsep{position:absolute;top:50%;width:1px;height:12px;margin-top:-6px;background:rgba(255,255,255,.16)}
.trail .tsep.split{height:18px;margin-top:-9px;background:rgba(255,255,255,.34)}
.trail .tul{position:absolute;left:0;bottom:4px;height:2px;width:8px;border-radius:2px;background:var(--ac);opacity:0;
  transition:opacity .15s ease,translate .22s cubic-bezier(.22,1,.36,1),width .22s cubic-bezier(.22,1,.36,1)}
.trail .tul.on{opacity:1}
@media (prefers-reduced-motion:reduce){.trail,.trail .tul{transition:none}}
.hud[data-wl=tokens] .readout{display:none}
.hud.ghost{transition-duration:.12s,.2s,.3s,.45s,.3s,.2s,.3s,.35s,.3s,.3s,.3s,.3s,.45s,.45s}

/* IN QUEUE: bigger + breathing glow */
@keyframes aq-breathe{0%,100%{text-shadow:0 0 4px color-mix(in srgb,var(--tone) 40%,transparent)}50%{text-shadow:0 0 14px var(--tone)}}
.hud.min[data-eye=radar]:not(.orb) .stext{font-size:14px;animation:aq-breathe 2.4s ease-in-out infinite}
.hud.lite[data-eye=radar] .stext{animation:none}
/* 8: crosshair opens up on hover */
.hud .ring:hover .xh{scale:1.15}
/* 9: border takes the state colour while running or auto-paused */
.hud.run,.hud.alert{border-color:color-mix(in srgb,var(--tone) 55%,rgba(255,255,255,.1))}


@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;

const css = (el, styles) => Object.assign(el.style, styles);

// Radius a circle centred at (x, y) needs to fully cover a w x h box whose corner is the origin
const coverRadius = (x, y, w, h) => Math.ceil(Math.hypot(Math.max(x, w - x), Math.max(y, h - y))) + 8;

// Tiny element factory: h('button', 'cls', { tip: '...' })
function h(tag, cls, props) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  const { tip, ...rest } = props || {};
  if (tip) e.dataset.tip = tip;
  return Object.assign(e, rest);
}

// --- Storage (chrome.storage.local) ---
// The bot's on/off state stays in local storage (per browser). Every other setting syncs across Chrome profiles.
const LOCAL_ONLY = ['enabled'];
let syncPending = {}, syncTimer = null;

function saveSettings(patch) {
  Object.assign(settings, patch);
  try {
    const localPatch = {}, syncPatch = {};
    for (const [k, v] of Object.entries(patch)) (LOCAL_ONLY.includes(k) ? localPatch : syncPatch)[k] = v;
    if (Object.keys(localPatch).length) chrome.storage.local.set(localPatch);
    // batch rapid changes (slider flicks) into one sync write: sync allows only ~120 writes per minute
    Object.assign(syncPending, syncPatch);
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      const out = syncPending;
      syncPending = {};
      try { chrome.storage.sync.set(out); } catch (err) { console.warn('[AutoQueue] Could not sync settings:', err.message); }
    }, 300);
  } catch (err) {
    console.warn('[AutoQueue] Could not save settings:', err.message);
  }
}

function loadSettings(callback) {
  try {
    chrome.storage.local.get(null, (local) => {
      chrome.storage.sync.get(null, (synced) => {
        // local is read first so existing users keep their settings; anything already synced wins
        const pick = (src) => Object.fromEntries(Object.keys(DEFAULTS).filter((k) => !LOCAL_ONLY.includes(k) && k in src).map((k) => [k, src[k]]));
        settings = { ...DEFAULTS, ...pick(local), ...pick(synced), enabled: local.enabled ?? DEFAULTS.enabled };
        if (!SIZE_SCALE[settings.size]) settings.size = 'S';
        if (![0, 1, 2, 5].includes(settings.joinTimeoutMin)) settings.joinTimeoutMin = DEFAULTS.joinTimeoutMin;
        if (!SKINS.includes(settings.skin)) settings.skin = DEFAULTS.skin;
        if (!WHEEL_LAYOUTS.includes(settings.wheelLayout)) settings.wheelLayout = DEFAULTS.wheelLayout;
        if (settings.effects !== 'lite') settings.effects = 'full';
        settings.score = settings.score !== false;
        settings.readyLate = settings.readyLate === true;
        settings.welcomed = settings.welcomed === true;
        isAutoReadyEnabled = settings.autoReady;
        isBotEnabled = settings.enabled === true;
        currentStatus = isBotEnabled
          ? { text: 'STANDBY', color: STATE.standby }
          : { text: 'PAUSED', color: STATE.paused };
        callback();
      });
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

let manualSince = 0;      // when READY UP (MANUAL) started waiting on you
let slowReady = false;    // true after 20s of waiting on a manual ready-up

function mixHex(a, b, t) {
  const n = (c, i) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
  return '#' + [0, 1, 2].map((i) => Math.round(n(a, i) * (1 - t) + n(b, i) * t).toString(16).padStart(2, '0')).join('');
}

// Carbon runs muted, liquid runs a touch lighter
function skinTone(c) {
  if (!/^#[0-9a-f]{6}$/i.test(c)) return c;
  if (settings.skin === 'liquid') return mixHex(c, '#ffffff', 0.12);
  if (settings.skin === 'carbon') return mixHex(c, '#8a8a8a', 0.25);
  return c;
}

// One color drives the accent bar, dot and status text
function currentTone() {
  if (slowReady) return skinTone(STATE.off);
  if (!isBotEnabled) return skinTone(currentStatus.text === 'PAUSED' ? STATE.paused : STATE.off); // your own pause is neutral; auto-pauses (banned, left, timeout) stay red
  if (currentStatus.text === 'STANDBY') return skinTone(STATE.standbyTone);
  return skinTone(currentStatus.color);
}

function toggleBot() {
  // another tab owns Play: tapping the eye takes over here instead of stopping the bot everywhere
  if (isBotEnabled && currentStatus.text === 'ACTIVE ELSEWHERE') {
    claimOwner();
    updateHUDStatus('STANDBY');
    return;
  }
  isBotEnabled = !isBotEnabled;
  pauseReason = null;
  saveSettings({ enabled: isBotEnabled });
  if (isBotEnabled) claimOwner(); // the tab you press Start in is the one that clicks Play
  if (!isBotEnabled) joinDeadline = null;
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(isBotEnabled ? 'STANDBY' : 'PAUSED');
}

function pauseBot(reasonText, persist) {
  isBotEnabled = false;
  pauseReason = true;
  joinDeadline = null;
  if (persist) saveSettings({ enabled: false }); // a ban stays paused after refresh / Chrome restart
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(reasonText || 'PAUSED');
  if (hudApi) hudApi.shake();
  // the HUD stays open as the pill with the reason until you tap the eye (start again) or click the pill (dismiss)
  console.log(`[AutoQueue] Auto-paused: ${reasonText}`);
}

function updateHUDStatus(text) {
  if (currentStatus.text === text) return;
  currentStatus = { text, color: stateOf(text).color };
  if (hudApi) hudApi.renderStatus(true);
}

// --- Floating HUD UI ---
function createControlPanel() {
  if (!document.body || document.getElementById('aq-host')) return;

  // Clean up listeners from a previous HUD instance
  if (hudAbort) hudAbort.abort();
  hudAbort = new AbortController();
  const { signal } = hudAbort;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Reduced transparency or more contrast = the Lite look automatically (no blur, grain), whatever the EFFECTS row says
  const prefLite = window.matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more)');
  let busy = false; // Ready Up / Game Found modal open: no backdrop blur over the site's animating modal
  const lowFx = () => settings.effects === 'lite' || prefLite.matches || busy;

  // Shadow DOM host: isolates the HUD from the site's CSS
  const host = h('div');
  host.id = 'aq-host';
  host.style.all = 'initial';
  // The host also acts as an invisible spacer at the very end of the page, so when you scroll to the bottom
  // the last page content (footers, buttons, text) can sit clear above the HUD instead of behind it
  host.style.display = 'block';
  host.style.height = '96px';
  host.style.width = '1px';
  const root = host.attachShadow({ mode: 'open' });
  const hud = h('div', 'hud');
  const tipEl = h('div', 'tip');
  const undoEl = h('div', 'undo');
  const undoBtn = h('button', '', { textContent: 'UNDO' });
  const undoDrain = h('span', 'udrain');
  undoEl.append(h('span', '', { textContent: 'Settings reset' }), undoBtn, undoDrain);
  const capEl = h('div', 'cap');
  const veil = h('div', 'veil'); // soft vignette behind the open wheel
  root.append(h('style', '', { textContent: HUD_CSS }), veil, hud, tipEl, undoEl, capEl);

  // Caption above the HUD: why the bot auto-paused (stays until you resume or tap it away), or a short notice
  let tempCap = '', tempCapTimer = null;
  const autoPaused = () => !!pauseReason && !isBotEnabled && /\(PAUSED\)$/.test(currentStatus.text);
  function showTempCap(text, ms = 5000) {
    tempCap = text;
    clearTimeout(tempCapTimer);
    tempCapTimer = setTimeout(() => { tempCap = ''; placeCap(); }, ms);
    placeCap();
  }
  function placeCap() {
    const bad = autoPaused();
    const text = radialOpen ? '' : bad ? `${stateOf(currentStatus.text).sub} \u00b7 tap the eye to resume` : tempCap;
    if (!text) { capEl.classList.remove('show'); return; }
    if (capEl.textContent !== text) capEl.textContent = text;
    capEl.style.setProperty('--cc', bad ? STATE.off : '#fbbf24');
    const r = hud.getBoundingClientRect(), w = capEl.offsetWidth, ht = capEl.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const left = Math.min(Math.max(8, r.right - w), Math.max(8, vw - w - 8));
    const top = r.top - ht - 10 >= 8 ? r.top - ht - 10 : r.bottom + 10;
    css(capEl, { left: `${left}px`, top: `${top}px` });
    capEl.classList.add('show');
  }
  capEl.addEventListener('click', () => {
    if (autoPaused()) { pauseReason = null; renderToggleState(); sleep(); }
    else { tempCap = ''; placeCap(); }
  });

  // --- Positioning ---
  let lift = 0; // px the HUD is nudged up to clear site UI
  let panelR = 0; // width of a big site panel on the right edge (the HUD slides out of its way)
  let panelElR = null; // the panel element itself, so its edge can be followed every frame
  let following = false, trackRaf = 0, trackUntil = 0, scanTick = 0, rawR = 0, trackStart = 0;

  const setTone = (t) => { hud.style.setProperty('--tone', t); };

  function applyAnchor() {
    hud.classList.toggle('glide', !following);
    css(hud, {
      top: 'auto',
      left: 'auto',
      bottom: `${DOCK_PAD.bottom + lift}px`,
      right: `${edgeR(panelR)}px`,
      transformOrigin: 'bottom right'
    });
    hud.style.setProperty('--sx', '-8px');
  }

  function applySkin() {
    hud.dataset.skin = settings.skin;
    tipEl.dataset.skin = settings.skin;
    setTone(currentTone());
    senseBackdrop(true);
    fitWidth();
  }

  function applyEffects() {
    hud.classList.toggle('lite', lowFx());
    senseBackdrop(true);
  }

  // Backdrop-aware glass: reads how light or dark the page is behind the HUD (computed styles, no canvas) and sets the Liquid tint + text scrim
  // (data-bd = dark / mid / light, with a little hysteresis). Only the brightness matters: the page's colours never tint the glass.
  let bdLevel = '', bdAt = 0, scrollAt = 0, scrollT = 0;
  function colorUnder(x, y) {
    let r = 255, g = 255, b = 255; // the canvas is white until a layer says otherwise
    const stack = document.elementsFromPoint(x, y);
    for (let i = stack.length - 1; i >= 0; i--) { // bottom layer first
      if (stack[i] === host) continue;
      const c = getComputedStyle(stack[i]).backgroundColor;
      if (!c.startsWith('rgb')) continue;
      const m = c.match(/[\d.]+/g);
      const a = m.length > 3 ? +m[3] : 1;
      if (!a) continue;
      r += (m[0] - r) * a; g += (m[1] - g) * a; b += (m[2] - b) * a;
    }
    return [r, g, b];
  }
  const lumOf = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  function senseBackdrop(force) {
    const now = performance.now();
    if (!hud.isConnected || (!force && (now - bdAt < 1200 || now - scrollAt < 250))) return;
    bdAt = now;
    let next = '';
    if (settings.skin === 'liquid' && !hud.classList.contains('lite')) {
      const r = hud.getBoundingClientRect();
      const at = (fx, fy) => colorUnder(r.left + r.width * fx, r.top + r.height * fy);
      const mid = [[0.2, 0.5], [0.5, 0.5], [0.8, 0.5], [0.5, 0.85]].map(([fx, fy]) => at(fx, fy));
      const L = mid.reduce((sum, c) => sum + lumOf(c), 0) / mid.length;
      next = L > 0.62 || (bdLevel === 'light' && L > 0.57) ? 'light'
        : L < 0.35 || (bdLevel === 'dark' && L < 0.4) ? 'dark' : 'mid';
    }
    if (next !== bdLevel) {
      bdLevel = next;
      if (next) hud.dataset.bd = next; else delete hud.dataset.bd;
    }
  }

  let lastScale = 0, scaleTimer = null;
  function applySize() {
    lastScale = hudScale();
    hud.style.transform = `scale(${lastScale})`;
    if (radialOpen) keepWheel(); // the HUD just grew / shrank under an open wheel: lay it out again instead of letting it fold away
  }
  // After a size change (or Reset) the eye moves and the old wheel layout is stale: keep the wheel open and rebuild it once the HUD has settled
  let wheelKeep = 0, relayoutTimer = null;
  function keepWheel() {
    wheelKeep = Date.now() + 2500;
    clearTimeout(relayoutTimer);
    relayoutTimer = setTimeout(() => {
      if (!radialOpen) return;
      closeSub();
      layoutWheel();
      refreshRadial();
    }, 480);
  }

  // --- The wheel folds away on its own shortly after the cursor leaves ---
  let hovering = false;
  hud.addEventListener('mouseenter', () => { hovering = true; });
hud.addEventListener('mouseleave', () => {
  hovering = false;
});

  // Liquid glass: while the cursor is over the HUD, the highlight leans toward it; away from the HUD nothing moves
  let specRaf = 0, specEv = null;
  hud.addEventListener('pointermove', (e) => {
    if (!PROPS_OK || reduceMotion || settings.skin !== 'liquid' || hud.classList.contains('lite')) return;
    specEv = e;
    if (specRaf) return;
    specRaf = requestAnimationFrame(() => {
      specRaf = 0;
      const r = hud.getBoundingClientRect();
      if (!specEv || !r.width || !r.height) return;
      const px = Math.min(100, Math.max(0, ((specEv.clientX - r.left) / r.width) * 100));
      const py = Math.min(100, Math.max(0, ((specEv.clientY - r.top) / r.height) * 100));
      hud.style.setProperty('--hx', `${(18 + (px - 18) * 0.45).toFixed(1)}%`);
      hud.style.setProperty('--hy', `${(-12 + (py + 12) * 0.3).toFixed(1)}%`);
    });
  }, { signal });
  hud.addEventListener('pointerleave', () => { hud.style.removeProperty('--hx'); hud.style.removeProperty('--hy'); }, { signal });

  // --- Styled instant tooltips (any element with data-tip) ---
  let tipTimer = null;
  let tipTarget = null;
  let warm = false;
  let warmTimer = null;

  function hideTip() {
    clearTimeout(tipTimer);
    tipTarget = null;
    tipEl.classList.remove('show');
    clearTimeout(warmTimer);
    warmTimer = setTimeout(() => { warm = false; }, 500);
  }

  let flashTimer = null;
  function flashTip(el, text, ms = 1400, icon) { clearTimeout(flashTimer); showTip(el, text, icon); flashTimer = setTimeout(hideTip, ms); }

  function showTip(t, text = t.dataset.tip, icon) {
    clearTimeout(warmTimer);
    warm = true;
    css(tipEl, { left: '0px', top: '0px' });
    tipEl.textContent = text;
    if (icon && ICONS[icon]) tipEl.insertAdjacentHTML('afterbegin', svgIcon(ICONS[icon]));
    const vw = window.innerWidth;
    const r = t.getBoundingClientRect();
    const tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
    const textRow = radialOpen && wheel && wheel.lay === 'tokens';
    if (radialOpen && wheel && !textRow && t.closest('.rb, .sb')) {
      // wheel tooltip: sits out past the option ring, in the direction of the icon, so it never covers the icons or their options
      const dx = r.left + r.width / 2 - wheel.ec.x, dy = r.top + r.height / 2 - wheel.ec.y, len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len;
      const near = t.closest('.rb') && subIdx < 0; // plain icon: sit just past its value label instead of out past the option ring
      const dist = (near ? WHEEL_R1 + 52 : WHEEL_R2 * wheel.k + 24) + Math.abs(ux) * tw / 2 + Math.abs(uy) * th / 2;
      const vh = window.innerHeight;
      const fx = Math.min(Math.max(8, wheel.ec.x + ux * dist - tw / 2), Math.max(8, vw - tw - 8));
      const fy = Math.min(Math.max(8, wheel.ec.y + uy * dist - th / 2), Math.max(8, vh - th - 8));
      tipEl.classList.remove('below');
      tipEl.classList.add('free');
      css(tipEl, { left: `${fx}px`, top: `${fy}px` });
      tipEl.classList.add('show');
      return;
    }
    tipEl.classList.remove('free');
    const left = Math.min(Math.max(8, r.left + r.width / 2 - tw / 2), Math.max(8, vw - tw - 8));
    const above = textRow ? !wheel.below : r.top - th - 8 >= 8; // text row: on the side away from the HUD
    const top = above ? Math.max(8, r.top - th - 8) : r.bottom + 8;
    tipEl.classList.toggle('below', !above);
    tipEl.style.setProperty('--ax', `${r.left + r.width / 2 - left}px`);
    css(tipEl, { left: `${left}px`, top: `${top}px` });
    tipEl.classList.add('show');
  }

  hud.addEventListener('mouseover', (e) => {
    const t = e.target.closest('[data-tip]');
    if (t === tipTarget) return;
    hideTip();
    if (!t) return;
    if (radialOpen && wheel && wheel.lay === 'tokens' && subIdx >= 0 && t.closest('.rb')) return; // the choices sit where this tip would go
    if (radialOpen && wheel && wheel.lay === 'tokens' && subIdx >= 0 && t.closest('.rb')) return; // the choices sit where this tip would go
    if (radialOpen && !t.closest('.sb') && !(wheel && wheel.lay === 'tokens')) return; // while the wheel is open only the option tips show (the icons use the readout; the text row has none, so it keeps its tips)
    tipTarget = t;
    tipTimer = setTimeout(() => showTip(t), warm ? 0 : 300);
  });
  hud.addEventListener('mouseleave', hideTip);
  hud.addEventListener('mousedown', hideTip);
  // keyboard parity: tabbing onto a wheel icon shows the same tooltip hovering it would
  hud.addEventListener('focusin', (e) => {
    const t = e.target.closest('.rb, .sb');
    if (!t || !radialOpen || !t.matches(':focus-visible')) return;
    hideTip();
    if (t.matches('.rb')) { setReadout(radBtns.indexOf(t)); return; }
    tipTarget = t;
    showTip(t);
  });
  hud.addEventListener('focusout', () => { hideTip(); if (typeof setReadout === 'function') setReadout(-1); });

  function makeStatusIcon(size) {
    const el = h('span');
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
        } else {
          css(el, { border: 'none', borderRadius: '0', backgroundColor: 'transparent' });
          el.innerText = glyph === 'spin' ? '…' : glyph;
        }
      }
    };
  }

  function hudWidth() {
    if (hud.classList.contains('orb')) return 58; // ring 40 + padding 16 + border 2 = a perfect circle
    // the wider of the ring and the label
    const iconW = statusIcon.el.offsetWidth > 0 ? statusIcon.el.offsetWidth + 6 : 0;
    const lab = iconW + statusText.scrollWidth;
    const mk = [...meta.children].filter((c) => c.offsetWidth > 0);
    const mw = mk.reduce((sum, c) => sum + c.offsetWidth, 0) + Math.max(0, mk.length - 1) * 6;
    // frameless label: its own width + the HUD's 1px border each side; never narrower than the ring and its outer arc
    return Math.max(72, Math.ceil(Math.max(lab, mw) + 2));
  }

  function fitWidth(instant) {
    if (!hud.isConnected) return;
    if (instant) hud.style.transition = 'none';
    hud.style.width = collapsed() ? `${hudWidth()}px` : '';
    if (instant) { void hud.offsetWidth; hud.style.transition = ''; }
  }

  // Orb: paused + collapsed (and not just auto-paused) = just the ring
  const wantOrb = () => collapsed() && !isBotEnabled && !pauseReason;
  let flipping = false;
  function syncOrb() {
    if (flipping) return;
    const want = wantOrb();
    if (want === hud.classList.contains('orb')) return;
    if (reduceMotion || !hud.isConnected || !hud.classList.contains('min')) { hud.classList.toggle('orb', want); return; }
    // Curved arc trajectory for pill-to-orb morphing
    flipping = true;
    const out = inner.animate([
      { transform: 'translate(0px, 0px) scale(1)', opacity: 1 },
      { transform: 'translate(-14px, -8px) scale(0.91)', opacity: 0.8, offset: 0.5 },
      { transform: 'translate(0px, 0px) scale(1)', opacity: 1 }
    ], { duration: 340, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });

    const toggleTimer = setTimeout(() => {
      hud.classList.toggle('orb', wantOrb());
      fitWidth();
    }, 170);

    out.onfinish = () => {
      clearTimeout(toggleTimer);
      hud.classList.toggle('orb', wantOrb());
      flipping = false;
      fitWidth();
      ring.animate([{ scale: '1' }, { scale: '1.05', offset: 0.45 }, { scale: '1' }], { duration: 300, easing: 'ease-out' }); // lands with one small settle
      out.cancel();
    };
  }

  // --- Header: the eye + status ---
  const header = h('div', 'hdr');

  const RING_TIP = 'Tap: start / stop · Hold: settings';
  const ring = h('span', 'ring', { tip: RING_TIP });
  let tipSummary = ''; // the current settings, one glance, under the eye's own hint
  const ringTip = () => RING_TIP + tipSummary;
  // Keyboard: the eye is a focusable button. Tab to it, Enter or Space starts / stops, Shift+Enter opens the quick-settings ring
  ring.tabIndex = 0;
  ring.setAttribute('role', 'button');
  ring.setAttribute('aria-label', 'Queue bot');
  ring.addEventListener('keydown', (e) => {
    if (e.target !== ring || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); if (radialOpen) closeRadial(); else openRadial(); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleBot(); learn('tap'); }
  });
  let longPressed = false, pressTimer = null, pressAt = null, radialOpen = false, radBtns = null;
  let wheelHeld = false; // true from the moment a hold opens the quick-settings ring until you let go (weapon wheel)
  let holdAnim = null, arcAnim = null, holdFx = null;
  const cancelPress = () => {
    hud.classList.remove('press');
    clearTimeout(pressTimer);
    clearTimeout(holdFx);
    pressAt = null;
    if (holdAnim) { holdAnim.cancel(); holdAnim = null; }
    if (arcAnim) { arcAnim.cancel(); arcAnim = null; }
  };
  ring.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.rb, .sb')) return;
    pressAt = { x: e.clientX, y: e.clientY };
    tickWave(e);
    hud.classList.add('press');
    // a tap shows nothing: the hold feedback (eye presses in, thin arc fills) only starts once it is clearly a hold
    holdFx = setTimeout(() => {
      if (!pressAt) return;
      if (!reduceMotion) holdAnim = ring.animate([{ scale: 1 }, { scale: 0.88 }], { duration: 280, easing: 'ease-out', fill: 'forwards' });
      if (!reduceMotion && holdArc) arcAnim = holdArc.animate([{ strokeDashoffset: 100, opacity: 1, stroke: currentTone() }, { strokeDashoffset: 0, opacity: 1, stroke: '#ffffff' }], { duration: 280, easing: 'linear', fill: 'forwards' });
    }, 200);
    pressTimer = setTimeout(() => {
      longPressed = true;
      wheelHeld = true;
      hud.classList.add('aiming');
      if (holdAnim) { holdAnim.cancel(); holdAnim = null; }
      if (arcAnim) { arcAnim.cancel(); arcAnim = null; }
      if (!reduceMotion) ring.animate([{ scale: 0.88 }, { scale: 1 }], { duration: 320, easing: SPRING });
      openRadial();
    }, 480);
  });
  ring.addEventListener('pointerup', cancelPress);
  ring.addEventListener('pointerleave', cancelPress);
  // hover magnet: the dial leans 1-2px toward the cursor
  ring.addEventListener('pointermove', (e) => {
    if (reduceMotion || radialOpen || e.target.closest('.rb, .sb')) return;
    const q = ring.getBoundingClientRect();
    const c = (v) => Math.max(-2, Math.min(2, v * 0.08));
    ring.style.translate = `${c(e.clientX - (q.left + q.width / 2))}px ${c(e.clientY - (q.top + q.height / 2))}px`;
  });
  ring.addEventListener('pointerleave', () => { ring.style.translate = ''; });
  ring.addEventListener('pointermove', (e) => {
    if (pressAt && Math.hypot(e.clientX - pressAt.x, e.clientY - pressAt.y) > 5) cancelPress();
  });
  ring.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target.closest('.rb, .sb')) return;           // radial buttons handle themselves
    if (longPressed) { longPressed = false; return; }  // the click that ends a long-press
    if (radialOpen) { closeRadial(); return; }
    if (!reduceMotion) ring.animate([{ scale: 1 }, { scale: '1.15 0.8', offset: 0.3 }, { scale: 1 }], { duration: 320, easing: SPRING });
    toggleBot();
    learn('tap');
  });
  const tickMarks = Array.from({ length: TICKS }, (_, i) => `<line class="tick" x1="14" y1="1.5" x2="14" y2="4.5" transform="rotate(${i * (360 / TICKS)} 14 14)"/>`).join('');
  ring.innerHTML = `<svg viewBox="0 0 28 28" aria-hidden="true">${tickMarks}<circle class="tmo" cx="14" cy="14" r="15.6" pathLength="100" transform="rotate(-90 14 14)"/><circle class="halo" cx="14" cy="14" r="6.5"/><circle class="holdarc" cx="14" cy="14" r="8.4" pathLength="100" transform="rotate(-90 14 14)"/><circle class="ping" cx="14" cy="14" r="4"/><g class="lid"><g class="xh"><circle cx="14" cy="14" r="5.4"/><path d="M14 6.6v3.6M14 17.8v3.6M6.6 14h3.6M17.8 14h3.6"/></g><g class="pgroup"><circle class="pupil" cx="14" cy="14" r="1.2"/></g></g><text class="count" x="14" y="14"></text><text class="count" x="14" y="14"></text></svg>`;
  const rad = h('div', 'rad');
  ring.append(rad);
  // wheel track (a faint arc under the icons) and aim ray (eye -> cursor while you hold)
  const trackSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  trackSvg.setAttribute('class', 'track');
  const trackPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  trackPath.setAttribute('pathLength', '100');
  const mkTrack = (cls) => {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('class', cls);
    p.setAttribute('pathLength', '100');
    p.style.opacity = '0';
    return p;
  };
  const trackDiv = mkTrack('div'); // thin divider between the bot settings and the look settings
  const trackConn = mkTrack('conn'); // rail linking an icon to its options
  trackConn.style.strokeDashoffset = '100';
  trackSvg.append(trackPath, trackDiv, trackConn);
  const ray = h('div', 'ray');
  // text row (tokens layout): frosted rail behind the tokens, hairline dividers and the gliding accent underline
  const trail = h('div', 'trail');
  const tokUl = h('div', 'tul');
  trail.append(tokUl);
  rad.append(trail, trackSvg, ray);
  const ticks = [...ring.querySelectorAll('.tick')];
  const pulseDot = ring.querySelector('.pupil');
  const pupilGroup = ring.querySelector('.pgroup');
  const ringPing = ring.querySelector('.ping');
  const holdArc = ring.querySelector('.holdarc');
  const lidEl = ring.querySelector('.lid');
  const haloEl = ring.querySelector('.halo');
  const countEl = ring.querySelector('.count');
  const xhEl = ring.querySelector('.xh');
  const tmoEl = ring.querySelector('.tmo');

  const statusWrap = h('div', 'status');
  const statusIcon = makeStatusIcon(12);
  const txt = h('div', 'txt');
  const statusText = h('span', 'stext');
  const statusSub = h('span', 'ssub');
  txt.append(statusText, statusSub);
  statusWrap.append(statusIcon.el, txt);
  // an auto-pause keeps the pill open; clicking the pill dismisses it (the bot stays stopped)
  statusWrap.addEventListener('click', (e) => {
    if (!pauseReason || isBotEnabled) return;
    e.stopPropagation();
    if (!reduceMotion) chip.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-16px) scale(.6)' }], { duration: 170, easing: 'ease-in' }); // the label folds up into the ring
    pauseReason = null;
    renderToggleState();
    sleep();
  });

  // Right-click the eye to open / close the wheel
  header.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (radialOpen) closeRadial(); else openRadial();
  });
  // Middle-click anywhere on the HUD toggles Auto-Ready
  hud.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  hud.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    toggleAutoReady(true);
    learn('mid');
  });

  const arTag = h('span', 'hx tag', { innerText: 'AUTO', tip: 'Auto-Ready is ON: the bot clicks Ready Up for you' });
  const hdrTimer = h('span', 'hx num');

  const meta = h('div', 'meta');
  meta.append(arTag, hdrTimer);
  const chip = h('div', 'chip'); // collapsed: the small label chip under the ring (display:contents when the HUD is open)
  chip.append(statusWrap, meta);
  header.append(ring, chip);

  // --- Crosshair: the dot follows the cursor ---
  let eyeAt = 0, eyeRect = null, eyeRectAt = 0, eyeX = 0, eyeY = 0, recentreTimer = null, glanceUntil = 0;
  const scripted = () => /^(scan|away)$/.test(hud.dataset.eye);
  const gazing = () => isBotEnabled && !reduceMotion && currentStatus.text === 'READY UP (MANUAL)';

  // Point the dot at (x, y); the crosshair drifts a little less, for depth
  function aim(x, y, r) {
    const dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2);
    const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 160);
    const px = Math.round((dx / d) * 2.4 * k * 4) / 4, py = Math.round((dy / d) * 1.1 * k * 4) / 4;
    if (px === eyeX && py === eyeY) return;
    ring.classList.remove('slow');
    eyeX = px; eyeY = py;
    pupilGroup.style.transform = `translate(${px}px, ${py}px)`;
    lidEl.style.translate = `${px * 0.3}px ${py * 0.3}px`;
    haloEl.style.translate = `${-px * 0.25}px ${-py * 0.25}px`;
  }

  function resetEye() {
    pupilGroup.style.transform = '';
    lidEl.style.translate = '';
    haloEl.style.translate = '';
    eyeX = eyeY = 0;
  }

  // Slow re-centre: once the cursor stops, the pupil glides back to the middle
  function recentre() {
    if (scripted() || gazing() || Date.now() < glanceUntil || (eyeX === 0 && eyeY === 0)) return;
    ring.classList.add('slow');
    resetEye();
  }

  window.addEventListener('pointermove', (e) => {
    if (reduceMotion || !isBotEnabled || scripted() || gazing() || Date.now() < glanceUntil || e.timeStamp - eyeAt < 40) return;
    eyeAt = e.timeStamp;
    if (!eyeRect || e.timeStamp - eyeRectAt > 400) { eyeRect = ring.getBoundingClientRect(); eyeRectAt = e.timeStamp; }
    aim(e.clientX, e.clientY, eyeRect);
    clearTimeout(recentreTimer);
    recentreTimer = setTimeout(recentre, 1600);
  }, { signal });

  // READY UP (MANUAL): the pupil looks at the site's real Ready Up button
  let gazeOn = false;
  function syncGaze() {
    const on = gazing();
    if (on && !gazeOn) {
      const look = () => {
        const b = findReadyButton();
        if (!b) return;
        const q = b.getBoundingClientRect();
        aim(q.left + q.width / 2, q.top + q.height / 2, ring.getBoundingClientRect());
      };
      look();
      gazeOn = true;
    } else if (!on && gazeOn) {
      gazeOn = false;
      resetEye();
    }
  }

  // Pupil swells with a flash of white when Ready Up shows / is clicked
  function dilate() {
    if (reduceMotion) return;
    pulseDot.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.8)', fill: '#fff', offset: 0.3 }, { transform: 'scale(1)' }],
      { duration: 520, easing: 'ease-out', composite: 'add' }
    );
  }

  function lockOn() {
  if (reduceMotion) return;
  xhEl.animate([{ scale: 1.5, rotate: '-45deg', opacity: 0.3 }, { scale: 0.8, rotate: '0deg', offset: 0.6 }, { scale: 1, opacity: 1 }], { duration: 420, easing: 'ease-out' });
}

  // --- Hotkey: Alt+Q ---
  function hotkey(e) {
    if (e.repeat) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyQ') {
      e.preventDefault();
      toggleBot();
    }
  }
  window.addEventListener('keydown', hotkey, { signal });
  prefLite.addEventListener('change', () => { applyEffects(); }, { signal });

  // --- Body: only the first-run welcome card lives here; after that the HUD is just the eye ---
  const body = h('div', 'body');
  const bin = h('div', 'bin');
  body.appendChild(bin);

  function applyMinimized(instant) {
    hud.classList.toggle('min', collapsed());
    syncOrb();
    fitWidth(instant);
  }

  function setAutoReady(v) {
    isAutoReadyEnabled = v;
    saveSettings({ autoReady: v });
    renderReadyState();
    refreshRadial();
  }
  function toggleAutoReady(flash) {
    setAutoReady(!isAutoReadyEnabled);
    if (flash) {
      flashTip(ring, `Auto-Ready ${isAutoReadyEnabled ? 'ON' : 'OFF'}`, 1400, 'check');
      if (!reduceMotion) xhEl.animate([{ scale: 1 }, { scale: 0.6, offset: 0.35 }, { scale: 1.08, offset: 0.7 }, { scale: 1 }], { duration: 340, easing: 'ease-out' });
    }
  }

  // First-run welcome card: it closes by itself once you have tapped the eye and opened the wheel (or tap GOT IT)
  const welcome = h('div', 'welcome');
  welcome.append(h('div', 'shead', { textContent: 'WELCOME' }));
  const welcomeLines = {};
  [['tap', 'tap', '<b>Tap</b> the eye to start / stop'],
    ['hold', 'hold', '<b>Hold</b> it (or right-click) to open the wheel: one tap changes Ready, Timeout or Score; Skin and Size open a small choice ring'],
    ['mid', 'mouse', '<b>Middle-click</b> toggles Auto-Ready']].forEach(([key, icon, html]) => {
    const line = h('div', 'wl');
    line.append(h('span', 'wi', { innerHTML: svgIcon(ICONS[icon]) }), h('span', '', { innerHTML: html }));
    welcome.append(line);
    welcomeLines[key] = line;
  });
  const welcomeLearned = new Set();
  let welcomeTimer = null;
  function finishWelcome() {
    clearTimeout(welcomeTimer);
    if (settings.welcomed) return;
    if (radialOpen) { welcomeTimer = setTimeout(finishWelcome, 600); return; } // let the wheel fold away first
    const done = () => {
      saveSettings({ welcomed: true });
      welcome.hidden = true;
      applyMinimized();
    };
    if (reduceMotion || welcome.hidden) return done();
    welcome.style.transformOrigin = '50% 0';
    welcome.animate([{ transform: 'none', opacity: 1 }, { transform: 'scale(0.15)', opacity: 0 }], { duration: 280, easing: 'ease-in', fill: 'forwards' }).onfinish = done;
  }
  function learn(key) {
    if (settings.welcomed || welcomeLearned.has(key)) return;
    welcomeLearned.add(key);
    welcomeLines[key].classList.add('done');
    if (welcomeLearned.has('tap') && welcomeLearned.has('hold')) {
      clearTimeout(welcomeTimer);
      welcomeTimer = setTimeout(finishWelcome, 1600);
    }
  }
  const welcomeActs = h('div', 'acts');
  const welcomeBtn = h('button', 'reset pop', { textContent: 'GOT IT' });
  welcomeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    finishWelcome();
  });
  welcomeActs.append(welcomeBtn);
  welcome.append(welcomeActs);
  welcome.hidden = settings.welcomed;

  function shake() {
    if (reduceMotion) return;
    hud.animate([{ translate: '0px' }, { translate: '-6px' }, { translate: '5px' }, { translate: '-3px' }, { translate: '2px' }, { translate: '0px' }], { duration: 380, easing: 'ease-out' });
  }

  // A round was scored: one gold pass of light around the ring plus a ping from the eye
  function scored(el) {
    sweep(STATE.score);
    if (!reduceMotion) ringPing.animate([{ transform: 'scale(1)', opacity: 0.8 }, { transform: 'scale(3)', opacity: 0 }], { duration: 650, easing: 'ease-out' });
    // glance: the pupil snaps to the header score for a second, then glides back
    if (el && !reduceMotion && !scripted() && !gazing()) {
      const q = el.getBoundingClientRect();
      glanceUntil = Date.now() + 1000;
      aim(q.left + q.width / 2, q.top + q.height / 2, ring.getBoundingClientRect());
      clearTimeout(recentreTimer);
      recentreTimer = setTimeout(recentre, 1020);
    }
  }

  // Manual ready-up: the HUD hops gently every 2s until you click Ready Up
  let nudged = false;
  function hop() {
    hud.animate([{ translate: '0 0' }, { translate: '0 -7px' }, { translate: '0 0' }, { translate: '0 -3px' }, { translate: '0 0' }], { duration: 650, easing: 'ease-out' });
  }
  function syncNudge() {
    // one gentle hop when the manual Ready Up starts, no repeating timer
    const on = currentStatus.text === 'READY UP (MANUAL)' && !reduceMotion;
    if (on && !nudged) { hop(); nudged = true; }
    else if (!on && nudged) { nudged = false; }
  }

  // Plain-English second line under the status
  function renderSub() {
    let s = stateOf(currentStatus.text).sub;
    if (typeof s === 'function') s = s();
    if (statusSub.textContent && statusSub.textContent !== s && !reduceMotion) statusSub.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
    statusSub.textContent = s;
    statusWrap.dataset.tip = `${currentStatus.text} \u00b7 ${statusSub.textContent}${pauseReason && !isBotEnabled ? ' \u00b7 Click to dismiss' : ''}`; // the plain-English line is the pill's tooltip
    // once the pill is dismissed the orb hides the status text: the eye's own tooltip keeps the reason
    ring.dataset.tip = /\(PAUSED\)$/.test(currentStatus.text) ? `${currentStatus.text} \u00b7 ${statusSub.textContent} \u00b7 Tap to start again` : ringTip();
  }

  // The eye's face for the current state
  function eyeState() {
    return isBotEnabled ? stateOf(currentStatus.text).eye : 'idle';
  }

  function renderStatus(flash) {
    if (currentStatus.text !== 'READY UP (MANUAL)') { manualSince = 0; slowReady = false; }
    else if (!manualSince) manualSince = Date.now();
    const tone = currentTone();
    const st = stateOf(currentStatus.text);
    const label = st.label || currentStatus.text;
    setTone(tone);
    hud.classList.toggle('alert', !!pauseReason && !isBotEnabled);
    hud.classList.toggle('calm', currentStatus.text === 'PAUSED'); // your own pause: accent-tinted eye; auto-pauses keep their red
    const eye = eyeState();
    if (hud.dataset.eye !== eye) {
      hud.dataset.eye = eye;
      if (/^(scan|away)$/.test(eye)) resetEye();
      eyeX = eyeY = 0;
    }
    syncNudge();
    syncGaze();
    if (statusText.dataset.l !== label) {
      statusText.dataset.l = label;
      const dots = label.match(/^(.*?)\.{3}$/);
      statusText.textContent = dots ? dots[1] : label;
      if (dots) statusText.insertAdjacentHTML('beforeend', '<span class="dots"><i>.</i><i>.</i><i>.</i></span>');
    }
    renderSub();
    statusIcon.set(st.glyph, tone);
    fitWidth();

    if (flash) {
      if (!reduceMotion) ringPing.animate([{ transform: 'scale(1)', opacity: 0.8 }, { transform: 'scale(3)', opacity: 0 }], { duration: 650, easing: 'ease-out' });
      if (!reduceMotion) {
        // label + underline: slide in together, the line draws out from the centre
        statusWrap.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: SPRING_SOFT }); // label and its line slide in as one
        statusWrap.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: 380, delay: 90, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards', pseudoElement: '::after' }); // the line draws out from the centre
      }
      if (currentStatus.text === 'MATCH FINISHED') finishFill();
      else if (!/PAUSED|STANDBY/.test(currentStatus.text)) sweep(tone);
      if (currentStatus.text === 'IN QUEUE' && !reduceMotion) ring.animate([{ transform: 'scale(1)' }, { transform: 'scale(.72)', offset: 0.35 }, { transform: 'scale(1.1)', offset: 0.7 }, { transform: 'scale(1)' }], { duration: 480, easing: 'ease-out' });
      if (/READY UP|READIED/.test(currentStatus.text)) { dilate(); lockOn(); }
    }
    placeCap();
  }

  let wasOn = false;
  renderToggleState = function () {
    if (isBotEnabled && !wasOn) bootUp();
    else if (!isBotEnabled && wasOn) sweep(STATE.stop, true, true);
    wasOn = isBotEnabled;
    ring.setAttribute('aria-pressed', String(isBotEnabled));
    hud.classList.toggle('run', isBotEnabled);
    syncOrb();
    renderStatus(false);
  };

  function renderReadyState() {
    arTag.hidden = !isAutoReadyEnabled;
    renderSub();
    fitWidth();
  }

  // Final 10s of the join timeout: the pupil is replaced by the seconds left
  let lastCount = 0;
  function syncCount(n) {
    if (n === lastCount) return;
    const prev = lastCount;
    lastCount = n;
    hud.classList.toggle('counting', n > 0);
    hud.classList.toggle('spin', n > 0 && n <= 3); // last 3s: the crosshair spins up
    if (!n) return;
    if (prev && !reduceMotion) { // the old digit drops out while the new one slides in from above
      const old = countEl.cloneNode(true);
      countEl.after(old);
      old.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateY(5px)', opacity: 0 }], { duration: 240, easing: 'ease-in' }).onfinish = () => old.remove();
    }
    countEl.textContent = String(n);
    if (!reduceMotion) countEl.animate([{ transform: 'translateY(-5px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 280, easing: 'ease-out' });
  }

  let lastTimerKey = null;
  let lastRingKey = '';
  let lastLit = 0;
  let lastHold = false; // the previous ring state was the re-queue fill (it must not "pop" like a drain when it ends)

  const popTick = (t, delay, color) => t.animate(
    [{ stroke: color, strokeWidth: TICK_W + 0.6 }, { stroke: 'rgba(255,255,255,.14)', strokeWidth: TICK_W }],
    { duration: 420, delay, easing: 'ease-out' }
  );

  // One pass of light around the ring (boot-up, ready sweep, power-down)
  // Colour only: each tick eases to the colour and back to whatever it was (no white). pulse = the whole ring at once instead of a running pass.
  function sweep(color, reverse, pulse) {
    if (reduceMotion) return;
    const glow = [{ stroke: color, strokeWidth: TICK_W + 0.8, offset: 0.35 }];
    ticks.forEach((t, i) => t.animate(glow, { duration: pulse ? 700 : 520, delay: pulse ? 0 : (reverse ? TICKS - 1 - i : i) * 22, easing: 'ease-in-out' }));
  }

  // Match finished: every tick fills green, holds a moment, then settles back
  function finishFill() {
    if (reduceMotion) return;
    const w = TICK_W + 0.6;
    const fill = [{ stroke: STATE.readied, strokeWidth: w, offset: 0.3 }, { stroke: STATE.readied, strokeWidth: w, offset: 0.75 }];
    ticks.forEach((t, i) => t.animate(fill, { duration: 1300, delay: i * 25, easing: 'ease-in-out' }));
  }

  // Tap on the dial: a small bump runs through the ticks nearest the press point
  function tickWave(e) {
    if (reduceMotion) return;
    const q = ring.getBoundingClientRect();
    const a = (Math.atan2(e.clientY - (q.top + q.height / 2), e.clientX - (q.left + q.width / 2)) * 180) / Math.PI + 90;
    const k = Math.round((((a % 360) + 360) % 360) / (360 / TICKS)) % TICKS;
    ticks.forEach((t, i) => {
      const d = Math.min(Math.abs(i - k), TICKS - Math.abs(i - k));
      t.animate([{ strokeWidth: TICK_W + 1.6, offset: 0.35 }], { duration: 380, delay: d * 28, easing: 'ease-out' });
    });
  }

  function bootUp() {
    if (reduceMotion) return;
    sweep(STATE.boot, false, true);
    hud.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
  }

  function renderTimer(force) {
    let text = null;
    let secs = null;
    let urgent = false;
    let lit = 0;
    let frac = 1;
    let arcF = null; // exact fraction for the outer arc (null = no countdown running)
    let hold = false; // the calm re-queue wait: the ring fills instead of draining and the urgent final-10s digit stays out of it
    if (currentStatus.text === 'REQUEUEING' && requeueUntil > Date.now()) {
      // re-queue hold: counts down the wait before Play is clicked again; the ring fills as the wait passes
      const ms = requeueUntil - Date.now();
      secs = Math.max(0, Math.ceil(ms / 1000));
      text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      lit = Math.ceil(Math.max(0, Math.min(1, 1 - ms / REQUEUE_MS)) * TICKS);
      frac = 1; // queue colour, not the join-timeout urgency colours
      hold = true;
      arcF = Math.max(0, Math.min(1, 1 - ms / REQUEUE_MS));
    } else if (readyLeft !== null) {
      // Ready Up window: the ring drains with the site's own 30s countdown, and the last 10s show as a big digit
      secs = Math.max(0, Math.ceil(readyLeft));
      text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      urgent = secs <= READY_LEFT_S;
      const f = Math.max(0, Math.min(1, readyLeft / READY_WINDOW_S));
      lit = Math.ceil(f * TICKS);
      arcF = f;
      frac = Math.round(f * 20) / 20;
    } else if (joinDeadline !== null) {
      const ms = joinDeadline - Date.now();
      secs = Math.max(0, Math.ceil(ms / 1000));
      text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      urgent = secs <= 10;
      arcF = Math.max(0, Math.min(1, ms / (settings.joinTimeoutMin * 60000)));
      lit = Math.ceil(Math.max(0, Math.min(1, ms / (settings.joinTimeoutMin * 60000))) * TICKS);
      frac = Math.round(Math.max(0, Math.min(1, ms / (settings.joinTimeoutMin * 60000))) * 20) / 20;
    }
    if (arcF !== null) {
      const want = `${(arcF * 100).toFixed(1)} 100`;
      if (!tmoEl.classList.contains('on') && !reduceMotion) { // a countdown just started: the arc draws itself in
        tmoEl.style.transition = 'none';
        tmoEl.style.strokeDasharray = want;
        void tmoEl.getBoundingClientRect();
        tmoEl.style.transition = '';
        tmoEl.animate([{ strokeDasharray: '0 100' }, { strokeDasharray: want }], { duration: 550, easing: 'ease-out' });
      } else tmoEl.style.strokeDasharray = want;
    }
    tmoEl.classList.toggle('on', arcF !== null);
    const slow = manualSince > 0 && Date.now() - manualSince > 20000;
    if (slow !== slowReady) { slowReady = slow; setTone(currentTone()); }
    // (the countdown ring and digit below carry the urgency)
    syncCount(!hold && secs !== null && secs > 0 && secs <= 10 ? secs : 0);
    // sky -> amber -> red as the join timeout drains
    const ringColor = urgent ? STATE.off
      : frac > 0.5 ? STATE.queue
      : frac > 0.2 ? mixHex(STATE.joining, STATE.queue, (frac - 0.2) / 0.3)
      : mixHex(STATE.off, STATE.joining, frac / 0.2);
    const ringKey = `${lit}|${ringColor}`;
    if (ringKey !== lastRingKey) {
      lastRingKey = ringKey;
      const prevRc = ring.style.getPropertyValue('--rc') || ringColor;
      ring.style.setProperty('--rc', ringColor);
      if (!reduceMotion && lit < lastLit && !lastHold) {
        for (let i = TICKS - lastLit; i < TICKS - lit; i++) popTick(ticks[i], (i - (TICKS - lastLit)) * 15, prevRc);
      }
      lastLit = lit;
      lastHold = hold;
      ticks.forEach((t, i) => {
        const on = i >= TICKS - lit;
        t.style.stroke = on ? ringColor : '';
        t.classList.toggle('lit', on);
        t.classList.toggle('head', on && lit < TICKS && i === TICKS - lit); // the leading edge of the drain glows
      });
    }
    if (!force && text === lastTimerKey) return;
    lastTimerKey = text;
    if (!reduceMotion && urgent && !hold && arcF !== null && hud.classList.contains('min')) tmoEl.animate([{ strokeWidth: 1.1 }, { strokeWidth: 2.4, offset: 0.3 }, { strokeWidth: 1.1 }], { duration: 420, easing: 'ease-out' }); // one small swell per second

    // the clock only shows while the join timeout or the re-queue wait is counting down
    hdrTimer.hidden = !text;
    hdrTimer.textContent = text || '';
    if (hud.classList.contains('min')) fitWidth();
    hdrTimer.style.color = ringColor;
  }

  let revealing = false;
  function skinReveal(from) {
    if (reduceMotion || revealing) return applySkin();
    const snap = (z) => {
      const cs = getComputedStyle(hud);
      const d = h('div');
      css(d, { position: 'absolute', inset: '0', zIndex: z, pointerEvents: 'none', borderRadius: 'inherit', overflow: 'hidden', backgroundImage: cs.backgroundImage, backgroundColor: cs.backgroundColor });
      hud.appendChild(d);
      return d;
    };
    revealing = true;
    const before = snap('-2');
    applySkin();
    const after = snap('-1');
    hud.style.background = 'none';
    const k = hud.getBoundingClientRect().width / hud.offsetWidth || 1;
    const p = hud.getBoundingClientRect(), g = (from || ring).getBoundingClientRect();
    const ax = (g.left + g.width / 2 - p.left) / k, ay = (g.top + g.height / 2 - p.top) / k;
    const at = `${ax}px ${ay}px`;
    const R = coverRadius(ax, ay, hud.offsetWidth, hud.offsetHeight);
    after.animate([{ clipPath: `circle(0px at ${at})` }, { clipPath: `circle(${R}px at ${at})` }], { duration: 520, easing: 'ease-out' })
      .onfinish = () => { hud.style.background = ''; before.remove(); after.remove(); revealing = false; };
  }

  // --- Settings: plain setters, driven by the wheel ---
  const setSize = (v) => { saveSettings({ size: v }); applySize(); };
  const setTimeoutMin = (v) => {
    saveSettings({ joinTimeoutMin: v });
    joinDeadline = null;
    // runs after the picker's own "Timeout: X" flash, so this warning is the one left on screen
    if (!v) setTimeout(() => flashTip(ring, 'No timeout: the bot may queue indefinitely', 2200), 0);
  };
  const setScore = (v) => { saveSettings({ score: v }); };
  const setReadyMode = (v) => {
    isAutoReadyEnabled = v !== 'off';
    saveSettings({ autoReady: isAutoReadyEnabled, readyLate: v === 'late' });
    renderReadyState();
  };
  const setSkin = (v, from) => { saveSettings({ skin: v }); skinReveal(from); };
  const syncLayoutAttr = () => { const v = WHEEL_LAYOUTS.includes(settings.wheelLayout) ? settings.wheelLayout : 'wheel'; if (hud.dataset.wl !== v) hud.dataset.wl = v; };
  const setWheelLayout = (v) => { saveSettings({ wheelLayout: v }); syncLayoutAttr(); if (radialOpen) { closeSub(); layoutWheel(); refreshRadial(); } };
  const RESET_KEYS = ['autoReady', 'readyLate', 'size', 'joinTimeoutMin', 'skin', 'effects', 'score', 'wheelLayout'];
  let undoSnap = null, undoTimer = null, undoShowTimer = null, undoDrainAnim = null;
  function hideUndo() {
    clearTimeout(undoTimer);
    clearTimeout(undoShowTimer);
    undoSnap = null;
    if (undoDrainAnim) undoDrainAnim.cancel();
    undoEl.classList.remove('show');
  }
  function showUndo() {
    const r = hud.getBoundingClientRect(), w = undoEl.offsetWidth, ht = undoEl.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const left = Math.min(Math.max(8, r.right - w), Math.max(8, vw - w - 8));
    const top = r.top - ht - 10 >= 8 ? r.top - ht - 10 : r.bottom + 10;
    css(undoEl, { left: `${left}px`, top: `${top}px` });
    undoEl.style.setProperty('--ac', getComputedStyle(hud).getPropertyValue('--ac').trim() || '#7dd3fc');
    undoEl.classList.add('show');
    if (undoDrainAnim) undoDrainAnim.cancel();
    if (!reduceMotion) undoDrainAnim = undoDrain.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: 6000, easing: 'linear', fill: 'forwards' });
    clearTimeout(undoTimer);
    undoTimer = setTimeout(hideUndo, 6000);
  }
  function applyBack(patch) {
    saveSettings(patch);
    syncLayoutAttr();
    isAutoReadyEnabled = settings.autoReady;
    joinDeadline = null;
    refresh();
  }
  function resetAll() {
    const prev = {}, patch = {};
    RESET_KEYS.forEach((k) => { prev[k] = settings[k]; patch[k] = DEFAULTS[k]; });
    applyBack(patch);
    undoSnap = prev;
    clearTimeout(undoShowTimer);
    undoShowTimer = setTimeout(showUndo, 450); // once the HUD has settled at its default size
  }
  undoBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const prev = undoSnap;
    hideUndo();
    if (prev) applyBack(prev);
  });

  // --- The wheel: hold the eye (or right-click it) and every setting is one flick away ---
  const SKIN_NAMES = { carbon: 'Carbon', liquid: 'Liquid', minimal: 'Flat' };
  const SKIN_SWATCH = {
    carbon: 'repeating-linear-gradient(45deg,#3a3d42 0 2px,#0b0d10 2px 5px)',
    liquid: 'linear-gradient(135deg,#d7f0ff,#4f7399)',
    minimal: 'linear-gradient(#1a2029,#1a2029)',
  };
  // icon ring / option ring radius in HUD px (the HUD size scale is applied on top); they follow the chosen wheel layout
  const LAYOUT_GEO = {
    wheel:  { r1: 104, r2: 150, hw: 28, hh: 38, min: 22, max: 40 }, // icons on an arc, value text under each
    tokens: { r1: 0,   r2: 0,   hw: 0,  hh: 0,  min: 0,  max: 0 },  // a row of text under (or above) the HUD
  };
  let WHEEL_R1 = LAYOUT_GEO.wheel.r1, WHEEL_R2 = LAYOUT_GEO.wheel.r2;
  const toRad = (d) => (d * Math.PI) / 180;
  const wrap180 = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
  let subIdx = -1, subOpenTimer = null, subCloseTimer = null; // sub-ring: which icon has its options fanned out
  let wheel = null; // layout of the open wheel: { ec: eye centre on screen, k: HUD scale, step, angles, arcB }

  const onOff = (cur, set, name) => ({ cur, set, opts: [
    { v: true, t: 'On', lab: 'On', tip: `${name} on` },
    { v: false, t: 'Off', lab: 'Off', tip: `${name} off` },
  ] });
  // One icon per setting; `sub` holds its options. Click / release on the icon itself cycles to the next option.
  const RADIAL = [
    { icon: 'check', name: 'Ready', state: () => (isAutoReadyEnabled ? 'on' : 'off'), sub: { cur: () => (!isAutoReadyEnabled ? 'off' : settings.readyLate ? 'late' : 'now'), set: setReadyMode, opts: [
      { v: 'now', t: 'Now', short: 'Now', lab: 'Instant', tip: 'Click Ready Up the moment it shows' },
      { v: 'late', t: '10s', short: '10s', lab: 'At 10s', tip: 'Click Ready Up with about 10s left' },
      { v: 'off', t: 'Off', short: 'Manual', lab: 'Manual', tip: 'You click Ready Up yourself' }] } },
    { icon: 'timer', name: 'Timeout', sub: { cur: () => settings.joinTimeoutMin, set: setTimeoutMin,
      opts: [{ v: 1, t: '1m' }, { v: 2, t: '2m' }, { v: 5, t: '5m' }, { v: 0, t: 'Off' }]
        .map((o) => ({ ...o, lab: o.t, tip: o.v ? `Stop if not in the queue after ${o.t}` : 'Never stop on a timeout' })) } },
    { icon: 'trophy', name: 'Score sync', state: () => (settings.score ? 'on' : 'off'), sub: onOff(() => settings.score, setScore, 'Score sync') },
    { icon: 'drop', name: 'Skin', ring: true, sub: { cur: () => settings.skin, set: (v, el) => setSkin(v, el),
      opts: SKINS.map((v) => ({ v, t: '', lab: SKIN_NAMES[v], tip: SKIN_NAMES[v], bg: SKIN_SWATCH[v] })) } },
    { icon: 'size', name: 'Size', ring: true, sub: { cur: () => settings.size, set: (v) => { if (v === 'reset') { resetAll(); closeRadial(); } else setSize(v); },
      opts: [['S', 'Small'], ['M', 'Medium'], ['L', 'Large']].map(([v, tip]) => ({ v, t: v, lab: v, tip }))
        .concat([{ v: 'reset', t: '\u21ba', lab: 'Reset', tip: 'Click to reset everything', reset: true }]) } },
    { icon: 'layout', name: 'Layout', sub: { cur: () => settings.wheelLayout, set: (v) => setWheelLayout(v),
      opts: [
        { v: 'wheel', t: 'Arc', lab: 'Arc', tip: 'Icons on an arc' },
        { v: 'tokens', t: 'Text', lab: 'Text', tip: 'A line of text under the HUD' }] } },
  ];
  const curShort = (it) => { const o = it.sub.opts.find((x) => x.v === it.sub.cur()) || it.sub.opts[0]; return o.short || o.t || o.lab; };
  const curLab = (it) => (it.sub.opts.find((o) => o.v === it.sub.cur()) || it.sub.opts[0]).lab;
  const cycle = (it) => {
    const o = it.sub.opts.filter((x) => !x.reset);
    const i = o.findIndex((x) => x.v === it.sub.cur());
    it.sub.set(o[(i + 1) % o.length].v, radBtns[RADIAL.indexOf(it)]);
  };

  // Applied icon sends out one ring
  function ripple(el) {
    if (reduceMotion || !el) return;
    const rp = h('span', 'rp');
    el.prepend(rp);
    rp.animate([{ transform: 'scale(1)', opacity: 0.9 }, { transform: 'scale(2.1)', opacity: 0 }], { duration: 520, easing: 'ease-out' }).onfinish = () => rp.remove();
  }
  // Centre readout: the aimed setting's name and value, just outside the HUD (replaces the hover tooltip on the wheel icons)
  let readoutTimer = null;
  function setReadout(i, ms) {
    clearTimeout(readoutTimer);
    if (i < 0 || !radialOpen || !radBtns || !radBtns[i]) { readout.classList.remove('on'); return; }
    readout.textContent = (radBtns[i].dataset.tip || '').replace(': ', ' \u00b7 ');
    const flip = hud.getBoundingClientRect().top < 56; // near the top of the screen: show it underneath instead
    readout.style.top = flip ? 'calc(100% + 8px)' : 'auto';
    readout.style.bottom = flip ? 'auto' : 'calc(100% + 8px)';
    readout.classList.add('on');
    if (ms) readoutTimer = setTimeout(() => readout.classList.remove('on'), ms);
  }
  // Aimed icon (-1 = none): updates the centre readout; in the text row the accent underline glides under that token
  let tokHover = -1;
  function updateUl(snap) {
    const i = tokHover >= 0 ? tokHover : subIdx; // while its choices are open the token keeps the line
    if (i < 0 || !wheel || wheel.lay !== 'tokens' || !radialOpen || !wheel.ws || !wheel.ws[i]) { tokUl.classList.remove('on'); return; }
    const fresh = !tokUl.classList.contains('on');
    const quick = fresh || snap; // appearing (or re-laid-out): jump to the spot, then fade in
    if (quick) tokUl.style.transition = 'none';
    tokUl.style.translate = `${wheel.xs[i] - wheel.ws[i] / 2 + 6 - wheel.railL}px 0`;
    tokUl.style.width = `${Math.max(8, wheel.ws[i] - 12)}px`;
    if (quick) { void tokUl.offsetWidth; tokUl.style.transition = ''; }
    tokUl.classList.add('on');
  }
  function aimTrack(i) {
    setReadout(i);
    tokHover = i;
    updateUl();
  }

  // Hold an icon: its full list of choices opens. A plain tap still cycles to the next value.
  const holdState = RADIAL.map(() => ({ t: null, fired: false }));
  function bindHold(el, i) {
    const st = holdState[i];
    el.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      st.fired = false;
      clearTimeout(st.t);
      st.t = setTimeout(() => { st.fired = true; openSub(i, true); }, 420);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => el.addEventListener(ev, () => clearTimeout(st.t)));
  }
  radBtns = RADIAL.map((it, i) => {
    const b = h('button', 'rb');
    b.innerHTML = svgIcon(ICONS[it.icon]);
    b.append(h('span', 'rv')); // the current value, written under the icon
    b.style.setProperty('--i', String(i));
    bindHold(b, i);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (holdState[i].fired) { holdState[i].fired = false; return; } // the hold already opened the choices
      if (it.ring) { if (subIdx === i) closeSub(); else openSub(i); return; } // Skin / Size: one tap opens the choices
      closeSub(); // a ring from another icon never stays open behind this tap
      cycle(it); refreshRadial(); setReadout(i, 1400); ripple(b); // everything else: one tap changes it and says what it changed to
      if (!reduceMotion) b.animate([{ scale: 1 }, { scale: 1.12 }, { scale: 1 }], { duration: 220, easing: 'ease-out' });
    });
    b.addEventListener('pointerenter', () => clearTimeout(subCloseTimer));
    b.addEventListener('pointerleave', armSubClose);
    b.addEventListener('pointerenter', () => aimTrack(i));
    b.addEventListener('pointerleave', () => aimTrack(-1));
    rad.append(b);
    return b;
  });

  // A thin ring marks the current choice and glides to the new one when you pick
  const selRing = h('span', 'selring');
  rad.append(selRing);
  function moveSelRing() {
    if (subIdx < 0) { selRing.classList.remove('on'); return; }
    const s = RADIAL[subIdx].sub, cur = s.cur();
    const j = subBtns.findIndex((b, k) => !!s.opts[k] && s.opts[k].v === cur);
    if (j < 0) { selRing.classList.remove('on'); return; }
    const b = subBtns[j], first = !selRing.classList.contains('on');
    if (first) selRing.style.transition = 'none'; // first appearance: no glide from wherever it was last
    selRing.style.setProperty('--sx', b.style.getPropertyValue('--x'));
    selRing.style.setProperty('--sy', b.style.getPropertyValue('--y'));
    selRing.style.width = `${b.offsetWidth + 8}px`;
    selRing.style.height = `${b.offsetHeight + 8}px`;
    selRing.style.borderRadius = b.classList.contains('sw') ? '50%' : '18px';
    if (first) { void selRing.offsetWidth; selRing.style.transition = ''; }
    selRing.classList.add('on');
  }

  // The sub-ring: four reusable option buttons (Timeout and Size have four); positions are set when it opens
  const subBtns = [0, 1, 2, 3].map((j) => {
    const b = h('button', 'sb');
    b.style.setProperty('--j', String(j));
    b.addEventListener('pointerenter', () => clearTimeout(subCloseTimer));
    b.addEventListener('pointerleave', armSubClose);
    b.addEventListener('click', (e) => { e.stopPropagation(); pickSub(j, true); });
    rad.append(b);
    return b;
  });

  // The longest run of directions in which a (2*hw x 2*hh) box, R px out from the eye, stays on screen.
  // That is how the wheel always opens toward the page, whichever corner the HUD sits in.
  function freeArc(ec, k, R, hw, hh, skip) {
    // the right side stops where the HUD docks, so the wheel never opens over the site's right toolbar (or an open drawer)
    const vw = document.documentElement.clientWidth - Math.max(0, edgeR(panelR) - 12), vh = document.documentElement.clientHeight, m = 12;
    const ok = Array.from({ length: 360 }, (_, d) => {
      const x = ec.x + Math.cos(toRad(d)) * R * k, y = ec.y + Math.sin(toRad(d)) * R * k;
      return !(skip && skip(d)) && x - hw * k >= m && x + hw * k <= vw - m && y - hh * k >= m && y + hh * k <= vh - m;
    });
    if (ok.every(Boolean)) return { start: 0, len: 360 };
    let best = { start: 180, len: 0 };
    for (let a = 0; a < 360; a++) {
      if (!ok[a] || ok[(a + 359) % 360]) continue; // only start at the beginning of a run
      let len = 0;
      while (len < 360 && ok[(a + len) % 360]) len++;
      if (len - 1 > best.len) best = { start: a, len: len - 1 }; // len = first to last usable direction
    }
    return best.len ? best : { start: 180, len: 180 };
  }

  // Text row layout: the settings are a line of tappable text under the HUD (above it when there is no room below)
  function layoutTokens(ec) {
    const vw = document.documentElement.clientWidth - Math.max(0, edgeR(panelR) - 12), vh = document.documentElement.clientHeight, m = 8;
    const hr = hud.getBoundingClientRect();
    const widths = radBtns.map((b) => b.offsetWidth || 56), gap = 6;
    const total = widths.reduce((a, w) => a + w, 0) + gap * (widths.length - 1);
    const left = Math.max(m, Math.min(vw - m - total, ec.x - total / 2));
    const below = hr.bottom + 8 + 24 + 40 < vh; // room for the row and the choices beneath it
    const y = below ? hr.bottom + 8 + 11 : hr.top - 8 - 11;
    wheel = { ec, k: 1, step: 30, angles: RADIAL.map(() => 0), lay: 'tokens', rad: RADIAL.map(() => 0), outerR: 0, arcB: { start: 0, len: 0 }, below, rowY: y, xs: [] };
    let x = left;
    radBtns.forEach((b, i) => {
      wheel.xs[i] = x + widths[i] / 2;
      b.style.setProperty('--x', `${Math.round(x - ec.x)}px`); // left edge of this token, relative to the eye
      b.style.setProperty('--y', `${Math.round(y - ec.y)}px`);
      b.style.setProperty('--lx', '0');
      b.style.setProperty('--ly', '1');
      x += widths[i] + gap;
    });
    trackPath.setAttribute('d', ''); trackDiv.setAttribute('d', '');
    // the frosted rail: a little wider than the row, drawn out from the eye's x position
    const railL = left - 18, railW = total + 36, fromEye = Math.max(0, Math.min(railW, ec.x - railL));
    wheel.ws = widths;
    wheel.railL = railL;
    trail.style.translate = `${railL - ec.x}px ${y - ec.y - 15}px`;
    trail.style.width = `${railW}px`;
    trail.style.setProperty('--cl', `${fromEye}px`);
    trail.style.setProperty('--cr', `${railW - fromEye}px`);
    trail.querySelectorAll('.tsep').forEach((d) => d.remove());
    const grpAt = RADIAL.findIndex((it) => it.ring); // the look settings (Skin, Size, Layout) start here
    for (let i = 0; i < widths.length - 1; i++) {
      const sep = h('div', i + 1 === grpAt ? 'tsep split' : 'tsep');
      sep.style.left = `${wheel.xs[i] + widths[i] / 2 + gap / 2 - railL}px`;
      trail.append(sep);
    }
    updateUl(true);
  }

  function layoutWheel() {
    syncLayoutAttr();
    const lay = WHEEL_LAYOUTS.includes(settings.wheelLayout) ? settings.wheelLayout : 'wheel', G = LAYOUT_GEO[lay];
    WHEEL_R1 = G.r1;
    WHEEL_R2 = G.r2;
    const r = ring.getBoundingClientRect();
    rad.style.scale = String(1 / hudScale()); // the wheel keeps the same real size whatever the HUD size (S / M / L)
    const k = 1;
    const ec = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    // the label chip sits under the ring: never open the wheel over it (directions pointing down)
    const skip = hud.classList.contains('orb') ? null : (d) => Math.sin(toRad(d)) > 0.6;
    if (lay === 'tokens') { layoutTokens(ec); return; }
    const gaps = RADIAL.length - 1;
    const A = freeArc(ec, k, WHEEL_R1, G.hw, G.hh, skip); // the wheel layout is 38 tall: icon + the value text under it
    // 40 degrees apart at most. When the free arc is short (the orb in a bottom corner) the icons squeeze closer, down to the
    // layout's minimum, instead of spilling past the screen edge where their value text would be cut off
    const grp = RADIAL.findIndex((x) => x.ring), GAP = grp > 0 ? 8 : 0; // a small extra gap where the look settings (Skin, Size, Layout) begin
    const step = Math.max(G.min, Math.min(G.max, (A.len - GAP) / gaps));
    const start = A.start + Math.max(0, (A.len - gaps * step - GAP) / 2);
    const angles = RADIAL.map((_, i) => start + i * step + (grp > 0 && i >= grp ? GAP : 0));
    wheel = { ec, k, step, angles, lay, rad: angles.map(() => WHEEL_R1), outerR: WHEEL_R1 + 18, arcB: freeArc(ec, k, WHEEL_R2, 29, 23, skip) };
    // the track: a faint arc just past the first and last icon
    const P = (a) => `${(Math.cos(toRad(a)) * WHEEL_R1).toFixed(1)} ${(Math.sin(toRad(a)) * WHEEL_R1).toFixed(1)}`;
    const a0 = angles[0] - 5, a1 = angles[gaps] + 5;
    wheel.a0 = a0;
    wheel.a1 = a1;
    trackPath.setAttribute('d', `M${P(a0)}A${WHEEL_R1} ${WHEEL_R1} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${P(a1)}`);
    if (grp > 0) {
      const dm = (angles[grp - 1] + angles[grp]) / 2, cx = Math.cos(toRad(dm)), cy = Math.sin(toRad(dm));
      trackDiv.setAttribute('d', `M${(cx * (WHEEL_R1 - 15)).toFixed(1)} ${(cy * (WHEEL_R1 - 15)).toFixed(1)}L${(cx * (WHEEL_R1 + 15)).toFixed(1)} ${(cy * (WHEEL_R1 + 15)).toFixed(1)}`);
    } else trackDiv.setAttribute('d', '');
    radBtns.forEach((b, i) => {
      b.style.setProperty('--x', `${Math.round(Math.cos(toRad(angles[i])) * WHEEL_R1)}px`);
      b.style.setProperty('--y', `${Math.round(Math.sin(toRad(angles[i])) * WHEEL_R1)}px`);
      b.style.setProperty('--lx', Math.cos(toRad(angles[i])).toFixed(2)); // the value label sits outward from the eye, away from its neighbours
      b.style.setProperty('--ly', Math.sin(toRad(angles[i])).toFixed(2));
      b.style.setProperty('--ang', `${angles[i]}deg`); // polar form of the same spot, for the arc entrance
      b.style.setProperty('--rad', `${WHEEL_R1}px`);
    });
  }

  function refreshSub() {
    if (subIdx < 0) return;
    const s = RADIAL[subIdx].sub, cur = s.cur();
    subBtns.forEach((b, j) => b.classList.toggle('cur', !!s.opts[j] && s.opts[j].v === cur));
    moveSelRing();
  }

  // Options sit on a second ring outside the icons, evenly spaced (~44px), centred on their icon as far as the screen allows
  function openSub(i, force) { // force: opened by holding an icon, so it works for every setting, not just Skin / Size / Layout
    if (!radialOpen || !wheel || subIdx === i || !RADIAL[i].sub || (!RADIAL[i].ring && !force)) return;
    const s = RADIAL[i].sub, n = s.opts.length, A = wheel.arcB;
    clearTimeout(subCloseTimer);
    subIdx = i;
    updateUl();
    let delta = (2 * Math.asin(25 / WHEEL_R2) * 180) / Math.PI;
    if ((n - 1) * delta > A.len) delta = A.len / (n - 1);
    const span = (n - 1) * delta, mid = A.start + A.len / 2, pa = wheel.angles[i];
    const lim = Math.max(0, A.len / 2 - span / 2);
    const dc = Math.max(-lim, Math.min(lim, wrap180(pa - mid)));
    const P2 = (a) => `${(Math.cos(toRad(a)) * WHEEL_R2).toFixed(1)} ${(Math.sin(toRad(a)) * WHEEL_R2).toFixed(1)}`;
    trackConn.setAttribute('d', `M${P2(mid + dc - span / 2)}A${WHEEL_R2} ${WHEEL_R2} 0 0 1 ${P2(mid + dc + span / 2)}`);
    trackConn.style.strokeDashoffset = '0';
    trackConn.style.opacity = '.5';
    subBtns.forEach((b, j) => {
      const o = s.opts[j];
      b.classList.toggle('shown', !!o);
      if (!o) return;
      const a = toRad(mid + dc + (j - (n - 1) / 2) * delta);
      b.style.setProperty('--px', `${Math.round(Math.cos(toRad(pa)) * wheel.rad[i])}px`); // starts at its icon...
      b.style.setProperty('--py', `${Math.round(Math.sin(toRad(pa)) * wheel.rad[i])}px`);
      b.style.setProperty('--x', `${Math.round(Math.cos(a) * WHEEL_R2)}px`);          // ...and fans out to here
      b.style.setProperty('--y', `${Math.round(Math.sin(a) * WHEEL_R2)}px`);
      b.textContent = o.t;
      b.classList.toggle('sw', !!o.bg);
      b.style.backgroundImage = o.bg || '';
      b.dataset.tip = b.ariaLabel = o.tip;
    });
    if (wheel.lay === 'tokens') { // text row: the choices form a short row beneath (or above) the token that was held
      const ws = subBtns.map((b, j) => (s.opts[j] ? b.offsetWidth || 44 : 0)), gap = 8;
      const total = ws.reduce((a, w) => a + w, 0) + gap * (n - 1);
      const vw = document.documentElement.clientWidth - Math.max(0, edgeR(panelR) - 12);
      let x = Math.max(8, Math.min(vw - 8 - total, wheel.xs[i] - total / 2));
      const y = wheel.rowY + (wheel.below ? 1 : -1) * 34;
      subBtns.forEach((b, j) => {
        if (!s.opts[j]) return;
        b.style.setProperty('--x', `${Math.round(x + ws[j] / 2 - wheel.ec.x)}px`);
        b.style.setProperty('--y', `${Math.round(y - wheel.ec.y)}px`);
        b.style.setProperty('--px', `${Math.round(wheel.xs[i] - wheel.ec.x)}px`);
        b.style.setProperty('--py', `${Math.round(wheel.rowY - wheel.ec.y)}px`);
        x += ws[j] + gap;
      });
      trackConn.setAttribute('d', '');
    }
    radBtns.forEach((b, k) => b.classList.toggle('parent', k === i));
    hud.classList.add('sub-open');
    refreshSub();
  }

  function closeSub() {
    clearTimeout(subOpenTimer);
    clearTimeout(subCloseTimer);
    if (subIdx < 0) return;
    subIdx = -1;
    updateUl();
    hud.classList.remove('sub-open');
    trackConn.style.strokeDashoffset = '100';
    trackConn.style.opacity = '0';
    subBtns.forEach((b) => b.classList.remove('shown', 'aim'));
    selRing.classList.remove('on');
    radBtns.forEach((b) => b.classList.remove('parent'));
  }

  function armSubClose() {
    clearTimeout(subCloseTimer);
    if (subIdx >= 0 && !wheelHeld) subCloseTimer = setTimeout(closeSub, 600);
  }

  // Which option button (if any) is under the pointer; a little slack so a flick doesn't have to be exact, and the nearest centre wins
  function subAt(x, y) {
    if (subIdx < 0) return -1;
    let best = -1, bd = Infinity;
    subBtns.forEach((b, j) => {
      if (!b.classList.contains('shown')) return;
      const q = b.getBoundingClientRect();
      if (x < q.left - 6 || x > q.right + 6 || y < q.top - 6 || y > q.bottom + 6) return;
      const d = Math.hypot(x - (q.left + q.width / 2), y - (q.top + q.height / 2));
      if (d < bd) { bd = d; best = j; }
    });
    return best;
  }

  function pickSub(j, clicked) {
    const p = subIdx;
    if (p < 0) return;
    const it = RADIAL[p], o = it.sub.opts[j];
    if (!o) return;
    if (o.reset && !clicked) { flashTip(subBtns[j], 'Click to reset everything'); return; } // never reset by accident on a flick release
    it.sub.set(o.v, subBtns[j]);
    if (o.reset) { closeSub(); return; } // the wheel folds away and the Undo pill takes over
    refreshRadial();
    setReadout(p, 1400);
    ripple(radBtns[p]);
    closeSub();
  }

  // Score sync is failing (reported by the sync loop): the Score button turns amber and says so
  let scoreIssue = false;
  function setScoreIssue(v) {
    if (v === scoreIssue) return;
    scoreIssue = v;
    refreshRadial();
    if (v && settings.score) showTempCap('Score sync unavailable · retrying');
  }

  function refreshRadial() {
    if (!radBtns) return;
    syncLayoutAttr();
    radBtns.forEach((b, i) => {
      const it = RADIAL[i];
      const warn = it.icon === 'trophy' && scoreIssue && settings.score;
      b.dataset.tip = b.ariaLabel = warn ? 'Score sync unavailable · retrying' : `${it.name}: ${curLab(it)}`;
      const rv = b.lastElementChild, nv = warn ? 'Retry' : curShort(it);
      if (rv.textContent !== nv) { // the value rolls in from above
        const had = rv.textContent;
        rv.textContent = nv;
        if (had && radialOpen && !reduceMotion) rv.animate([{ transform: 'translateY(-7px) scale(.85)', opacity: 0 }, { transform: 'scale(1.2)', opacity: 1, offset: 0.55 }, { transform: 'none', opacity: 1 }], { duration: 300, easing: 'ease-out' });
      }
      const st = it.state && it.state();
      b.classList.toggle('on', st === 'on' && !warn);
      b.classList.toggle('off', st === 'off');
      b.classList.toggle('warn', warn);
      if (tipTarget === b) showTip(b);
    });
    if (radialOpen && wheel && wheel.lay === 'tokens') layoutWheel(); // token widths follow their values
    // the eye's own tooltip doubles as a settings summary
    const ready = RADIAL.find((x) => x.icon === 'check'), to = RADIAL.find((x) => x.icon === 'timer');
    tipSummary = `\nReady ${curLab(ready)} \u00b7 Timeout ${curShort(to)} \u00b7 Score ${settings.score ? 'On' : 'Off'}\n${SKIN_NAMES[settings.skin]} \u00b7 Size ${settings.size}`;
    if (!/\(PAUSED\)$/.test(currentStatus.text)) ring.dataset.tip = ringTip();
    if (tipTarget === ring) showTip(ring);
    refreshSub();
  }

  let settleTimer = null; // after the opening sweep the icons answer the cursor with no stagger delay
  function openRadial() {
    if (radialOpen) return;
    radialOpen = true;
    hideTip();
    layoutWheel();
    refreshRadial();
    veil.style.setProperty('--vx', `${wheel.ec.x}px`);
    veil.style.setProperty('--vy', `${wheel.ec.y}px`);
    veil.classList.add('on');
    hud.classList.add('rad-open');
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => hud.classList.add('settled'), 520);
    placeCap();
    learn('hold');
  }

  function closeRadial() {
    if (!radialOpen) return;
    closeSub();
    radialOpen = false;
    wheel = null;
    clearTimeout(settleTimer);
    radBtns.forEach((b) => b.style.removeProperty('--prox'));
    hud.classList.remove('rad-open', 'aiming', 'settled');
    veil.classList.remove('on');
    tokHover = -1;
    tokUl.classList.remove('on');
    setReadout(-1);
    placeCap();
  }

  window.addEventListener('mousedown', (e) => {
    if (radialOpen && !e.composedPath().includes(ring)) closeRadial();
  }, { signal });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !radialOpen) return;
    const inWheel = !!root.activeElement && rad.contains(root.activeElement);
    closeRadial();
    if (inWheel) ring.focus(); // keyboard users land back on the eye instead of losing focus to the page
  }, { signal });

  // Weapon wheel: hold the eye, flick toward an icon (it lights up), release to apply it.
  // Rest on an icon for a moment and its option ring fans out: flick on to an option and release to set it directly.
  // Releasing near the eye or away from every icon just leaves the ring open.
  function wheelIndex(x, y) {
    if (!wheel) return -1;
    const dx = x - wheel.ec.x, dy = y - wheel.ec.y;
    if (Math.hypot(dx, dy) < Math.max(12, 18 * wheel.k)) return -1;
    if (wheel.lay === 'tokens') return -1; // the text row is tapped, not flicked
    const a = (Math.atan2(dy, dx) * 180) / Math.PI;
    let best = -1, bd = wheel.step * 0.75;
    wheel.angles.forEach((t, i) => {
      const d = Math.abs(wrap180(a - t));
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }
  const outerZone = (x, y) => !!wheel && subIdx >= 0 && wheel.outerR > 0 && Math.hypot(x - wheel.ec.x, y - wheel.ec.y) > wheel.outerR * wheel.k; // out among the options
  let aimIdx = -2; // the icon the wheel is pointing at (so the dwell timer only restarts when that changes)
  window.addEventListener('pointermove', (e) => {
    if (!wheelHeld || !radBtns || !wheel) return;
    // aim ray: a thin line from the eye toward the cursor
    const rx = e.clientX - wheel.ec.x, ry = e.clientY - wheel.ec.y;
    ray.style.width = `${Math.min(260, Math.max(0, Math.hypot(rx, ry) - 14))}px`;
    ray.style.transform = `rotate(${Math.atan2(ry, rx)}rad) translateX(14px)`;
    const j = subAt(e.clientX, e.clientY);
    subBtns.forEach((b, k) => b.classList.toggle('aim', k === j));
    if (j >= 0) { radBtns.forEach((b) => b.classList.remove('aim')); return; } // pointing at an option: keep the ring as it is
    if (outerZone(e.clientX, e.clientY)) return;                              // travelling between icon and option
    const i = wheelIndex(e.clientX, e.clientY);
    radBtns.forEach((b, k) => b.classList.toggle('aim', k === i));
    aimTrack(i);
    if (i !== aimIdx) {
      aimIdx = i;
      clearTimeout(subOpenTimer);
      if (subIdx >= 0 && i !== subIdx) closeSub();
      if (i >= 0 && i !== subIdx && RADIAL[i].ring) subOpenTimer = setTimeout(() => openSub(i), 200);
    }
  }, { signal });
  window.addEventListener('pointerup', (e) => {
    if (!wheelHeld) return;
    wheelHeld = false;
    hud.classList.remove('aiming');
    aimTrack(-1);
    aimIdx = -2;
    clearTimeout(subOpenTimer);
    radBtns.forEach((b) => b.classList.remove('aim'));
    subBtns.forEach((b) => b.classList.remove('aim'));
    const j = subAt(e.clientX, e.clientY);
    if (j >= 0) { pickSub(j, false); setTimeout(closeRadial, 900); return; } // released on an option: set it, then fold the ring
    const outer = outerZone(e.clientX, e.clientY);
    closeSub();
    if (outer) return;
    const i = wheelIndex(e.clientX, e.clientY);
    if (i < 0) return;
    if (RADIAL[i].ring) { cycle(RADIAL[i]); refreshRadial(); setReadout(i, 1400); ripple(radBtns[i]); } // released on Skin / Size: step to the next choice
    else radBtns[i].click();
    setTimeout(closeRadial, 900); // let the toast show, then fold the ring
  }, { signal });

  // Proximity: an icon swells a little as the cursor nears it (hover mode; while you hold and flick, the aimed icon lights up instead)
  let proxRaf = 0, proxEv = null;
  window.addEventListener('pointermove', (e) => {
    if (!radialOpen || wheelHeld || !wheel || !radBtns || reduceMotion) return;
    proxEv = e;
    if (proxRaf) return;
    proxRaf = requestAnimationFrame(() => {
      proxRaf = 0;
      if (!radialOpen || !wheel || !proxEv || wheel.lay === 'tokens') return;
      radBtns.forEach((b, i) => {
        const cx = wheel.ec.x + Math.cos(toRad(wheel.angles[i])) * WHEEL_R1 * wheel.k;
        const cy = wheel.ec.y + Math.sin(toRad(wheel.angles[i])) * WHEEL_R1 * wheel.k;
        const d = Math.hypot(proxEv.clientX - cx, proxEv.clientY - cy);
        b.style.setProperty('--prox', Math.max(0, Math.min(1, 1 - (d - 20) / 60)).toFixed(2));
      });
    });
  }, { signal });

  // Stop this HUD's loops if the site removes it and a fresh one is built
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(trackRaf);
    clearTimeout(avoidTimer);
    clearTimeout(subOpenTimer);
    clearTimeout(subCloseTimer);
    clearTimeout(undoTimer);
    clearTimeout(undoShowTimer);
    clearTimeout(recentreTimer);
    clearTimeout(relayoutTimer);
    clearTimeout(settleTimer);
    clearTimeout(tempCapTimer);
    clearTimeout(welcomeTimer);
    clearTimeout(scaleTimer);
    cancelAnimationFrame(specRaf);
    cancelAnimationFrame(proxRaf);
  });

  // --- Assemble ---
  bin.append(welcome);
  const inner = h('div', 'inner');
  inner.append(header, body);
  const readout = h('div', 'readout'); // centre readout: aimed wheel setting
  hud.append(inner, readout);
  syncLayoutAttr();

  if (PROPS_OK) hud.classList.add('arc');

  // Apply saved state, then dock to corner
  applyEffects();
  applyMinimized();
  applySize();
  applySkin();
  applyAnchor();
  document.body.appendChild(host);

  renderReadyState();
  renderTimer(true);
  renderToggleState();
  fitWidth(true);
  refreshRadial();

  function refresh() {
    applyEffects();
    applyMinimized();
    applySize();
    applySkin();
    applyAnchor();
    renderReadyState();
    renderTimer(true);
    welcome.hidden = settings.welcomed;
    refreshRadial();
  }
  function sleep() { syncOrb(); fitWidth(); }
  const setBusy = (v) => { if (busy === v) return; busy = v; applyEffects(); };
  // The site changed page: one dip-and-bounce says the HUD re-scanned
  function dip() {
    if (reduceMotion) return;
    hud.animate([{ translate: '0 0' }, { translate: '0 8px', offset: 0.3 }, { translate: '0 -3px', offset: 0.65 }, { translate: '0 0' }], { duration: 440, easing: 'ease-out' });
  }
  // Back on the tab: a ping from the eye and a brief brightening
  function pulse() {
    if (reduceMotion) return;
    ringPing.animate([{ transform: 'scale(1)', opacity: 0.8 }, { transform: 'scale(3)', opacity: 0 }], { duration: 650, easing: 'ease-out' });
    hud.animate([{ filter: 'brightness(1.4)' }, { filter: 'none' }], { duration: 450, easing: 'ease-out' });
  }
  hudApi = { renderStatus, renderTimer, refresh, shake, sleep, scored, setBusy, scoreIssue: setScoreIssue, dip, pulse };

  if (!reduceMotion) hud.animate([{ opacity: 0, translate: '28px 0' }, { opacity: 1, translate: '0 0' }], { duration: 350, easing: 'ease-out' }); // slides in from the right edge

  function avoidSiteUI() {
    lastAvoid = Date.now();
    if (document.hidden || !hud.isConnected || modalOpen) return;
    senseBackdrop(); // throttled inside: re-reads the colours behind the HUD about once a second
    placeCap();
    const r = hud.getBoundingClientRect();
    const base = r.bottom + lift;
    const top = r.top + lift;
    let need = 0;
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 3; j++) {
        const x = r.left + (r.width * (i + 0.5)) / 4;
        const y = top + ((base - top) * (j + 0.5)) / 3;
        for (const el of document.elementsFromPoint(x, y)) {
          if (el === host || el === document.documentElement || el === document.body) continue;
          let n = el;
          while (n && n !== document.body && getComputedStyle(n).position !== 'fixed') n = n.parentElement;
          if (!n || n === document.body) continue;
          const b = n.getBoundingClientRect();
          if (b.height > 200) continue;
          need = Math.max(need, base - b.top + 8);
        }
      }
    }
    const next = Math.min(140, Math.max(0, Math.round(need)));

    if (Math.abs(next - lift) > 1) {
      lift = next;
      applyAnchor();
    }
    if (trackRaf) return; // a panel is sliding right now: the frame loop owns the sideways position
    const sc = scanPanels();
    panelElR = sc.elR;
    if (Math.abs(sc.pr - panelR) > 1) {
      panelR = sc.pr;
      following = false; // not mid-slide: glide there
      applyAnchor();
    }
  }

  // A big fixed panel hugging the right screen edge (e.g. the missions / alerts drawer): the HUD slides out of its way
  function scanPanels() {
    const cw = document.documentElement.clientWidth, ch = document.documentElement.clientHeight;
    const out = { pr: 0, elR: null };
    for (const y of [ch * 0.3, ch * 0.7]) {
      for (const el of document.elementsFromPoint(cw - 6, y)) {
        if (el === host || el === document.documentElement || el === document.body) continue;
        let n = el;
        while (n && n !== document.body && getComputedStyle(n).position !== 'fixed') n = n.parentElement;
        if (!n || n === document.body) continue;
        const b = n.getBoundingClientRect();
        if (b.height < ch * 0.6 || b.width < 140 || b.width > cw * 0.7) continue;
        if (b.right >= cw - 6) { const v = Math.round(cw - b.left); if (v > out.pr) { out.pr = v; out.elR = n; } }
      }
    }
    return out;
  }

  // Cheap per-frame read of the panels already found (no hit-testing)
  function readPanels() {
    const cw = document.documentElement.clientWidth;
    let pr = 0;
    if (panelElR && panelElR.isConnected) {
      const b = panelElR.getBoundingClientRect();
      if (b.width > 0 && b.right >= cw - 6) pr = Math.max(0, Math.round(cw - b.left));
    }
    return { pr };
  }

  // While a panel slides in or out, follow its edge every frame so the HUD moves WITH it as one motion
  function startTrack() {
    trackStart = performance.now();
    trackUntil = trackStart + 1100;
    rawR = panelR;
    if (!trackRaf) trackRaf = requestAnimationFrame(trackStep);
  }
  function trackStep(now) {
    trackRaf = 0;
    if (document.hidden || !hud.isConnected) { following = false; return; }
    if (!panelElR && (now - trackStart < 450 || scanTick++ % 3 === 0)) { // not found yet (still off-screen): look every frame at first, then every few
      panelElR = scanPanels().elR;
    }
    const { pr } = readPanels();
    const dr = pr - rawR;
    rawR = pr;
    const smooth = Math.abs(dr) <= 90;
    // lead by one frame: the panel animates on the compositor, slightly ahead of what the page can read
    const tr = smooth ? Math.max(0, pr + dr) : pr;
    if (tr !== panelR) {
      const jump = Math.abs(tr - panelR) > 90; // instant show/hide: glide instead of follow
      following = !jump;
      panelR = tr;
      applyAnchor();
      trackUntil = Math.max(trackUntil, now + 350); // keep following while it is still moving
    }
    if (now < trackUntil) trackRaf = requestAnimationFrame(trackStep);
    else { following = false; if (!panelR) panelElR = null; applyAnchor(); }
  }

  // Re-check soon after clicks / transitions (that is when site panels open), not only on the timer
  let avoidTimer = null, lastAvoid = 0;
  const scheduleAvoid = () => {
    if (avoidTimer) return; // one pending check at a time, at most ~3 per second
    avoidTimer = setTimeout(() => { avoidTimer = null; avoidSiteUI(); }, Math.max(160, 350 - (Date.now() - lastAvoid)));
  };
  document.addEventListener('click', () => { startTrack(); scheduleAvoid(); }, { capture: true, signal });
  document.addEventListener('transitionend', scheduleAvoid, { capture: true, signal });
  // Site tooltips (e.g. the right toolbar's "Collapse" label) open to the left of the toolbar and can land under the HUD.
  // While the cursor is on the strip beside the HUD (that toolbar), fade the HUD out; it returns when the cursor leaves.
  let ghostRaf = 0, mx = 0, my = 0;
  const syncGhost = () => {
    ghostRaf = 0;
    const r = hud.getBoundingClientRect();
    // hover lift: once lifted, the 3px band the HUD just rose out of still counts as inside, so it can't flicker
    if (!radialOpen) hud.classList.toggle('lift', mx >= r.left && mx <= r.right && my >= r.top && my <= r.bottom + (hud.classList.contains('lift') ? 3 : 0));
    // not while a big site panel (missions / alerts drawer) is open: the HUD already sits beside it and the cursor is meant to be there
    if (radialOpen || panelR > 0) { hud.classList.remove('ghost'); return; }
    hud.classList.toggle('ghost', mx > r.right + 4 && my > r.top - 50 && my < r.bottom + 50);
  };
  document.addEventListener('mousemove', (e) => {
    mx = e.clientX; my = e.clientY;
    if (!ghostRaf) ghostRaf = requestAnimationFrame(syncGhost);
  }, { passive: true, signal });
  document.documentElement.addEventListener('mouseleave', () => hud.classList.remove('ghost', 'lift'), { signal });
  window.addEventListener('scroll', () => { scrollAt = performance.now(); clearTimeout(scrollT); scrollT = setTimeout(() => senseBackdrop(true), 260); }, { capture: true, passive: true, signal });
  const siteTimer = setInterval(avoidSiteUI, 900);
  signal.addEventListener('abort', () => clearInterval(siteTimer));
  window.addEventListener('resize', avoidSiteUI, { signal });
  window.addEventListener('resize', () => {
    clearTimeout(scaleTimer);
    scaleTimer = setTimeout(() => { if (hudScale() !== lastScale) applySize(); }, 150); // small window / high zoom: one notch smaller
  }, { signal });
  avoidSiteUI();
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
    if (hudApi) hudApi.setBusy(false);
    if (isBotEnabled) {
      const phase = pageSnapshot().phase;
      updateHUDStatus(phase);
    }
    return;
  }

  const snap = pageSnapshot();
  modalOpen = !!readyBtn || (snap.found && !snap.cancelled);
  if (hudApi) hudApi.setBusy(modalOpen);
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
let lastPath = location.pathname;
function tick() {
  const nowT = Date.now();
  if (nowT - lastTickAt < 140) return; // the site's own countdown mutates the DOM constantly
  lastTickAt = nowT;
  if (location.pathname !== lastPath) { lastPath = location.pathname; if (hudApi) hudApi.dip(); }
  if (!isBotEnabled) {
    const t = Date.now();
    if (t - lastIdleTick < 500) return;
    lastIdleTick = t;
  }
  runTick();
  if (hudApi) hudApi.renderTimer(false);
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

  // Tab owner: claim when this tab is focused on a page with a Play button; owner pings so others know it's alive
  const claimIfPlayable = () => { if (!document.hidden && findPlayButton()) claimOwner(); };
  window.addEventListener('focus', claimIfPlayable);
  document.addEventListener('visibilitychange', claimIfPlayable);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && hudApi) hudApi.pulse(); });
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
        if (hudApi) hudApi.refresh();
      }
      const on = settings.enabled === true;
      if (on === isBotEnabled) return;
      isBotEnabled = on;
      pauseReason = null;
      if (!on) joinDeadline = null;
      if (typeof renderToggleState === 'function') renderToggleState();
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
  let glanceEl = null;   // the header number that just changed (the eye glances at it)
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
    glanceEl = el;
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
  let issue = false;    // the HUD has been told that score sync is struggling
  let warnedHeader = false;
  const setIssue = (v) => {
    if (v === issue) return;
    issue = v;
    if (hudApi && hudApi.scoreIssue) hudApi.scoreIssue(v);
  };

  async function sync() {
    const id = matchId();
    if (busy && Date.now() - busyAt > 12000) busy = false; // watchdog
    if (busy || document.hidden || !id || !settings.score || id === doneId) return;
    if (id !== lastId) { lastId = id; lastSig = ''; prevLive = null; noHeader = 0; warnedHeader = false; setIssue(false); } // new match: the first read is not a score change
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
      if (!data) return;

      const maps = data.maps || [];
      const scored = maps.filter((m) => m.firstScore != null && m.secondScore != null);
      const open = scored.find((m) => !m.isFinished);

      // The match's own score is already a number (0) before it starts, so it only means "finished" once no scored map is still being played.
      // The site draws final scores itself: nothing left to poll.
      const cs = data.scores && data.scores.challengerTeam && data.scores.challengerTeam.score;
      if (/^\d+$/.test(String(cs)) && !open && (scored.length || (maps.length && maps.every((m) => m.isFinished)))) {
        doneId = id;
        setIssue(false);
        return;
      }
      if (!scored.length) { setIssue(false); return; } // not started yet: nothing to show

      const live = open || scored[scored.length - 1];
      const sig = scored.map((m) => `${m.id}:${m.firstScore}-${m.secondScore}`).join('|');
      const moved = lastSig !== '' && sig !== lastSig;
      glanceEl = null;
      const header = updateHeader(
        live.firstScore, live.secondScore,
        moved && prevLive && prevLive.a !== live.firstScore,
        moved && prevLive && prevLive.b !== live.secondScore,
        live.map && live.map.name
      );
      for (const m of scored) updateMapCard(m.map.name, m.firstScore, m.secondScore, header, moved);
      prevLive = { a: live.firstScore, b: live.secondScore };

      // The page may still be drawing right after the redirect: look again soon; if the header never shows up, say so
      noHeader = header ? 0 : noHeader + 1;
      if (noHeader >= 8) {
        setIssue(true);
        if (!warnedHeader) { warnedHeader = true; console.warn('[AutoQueue] Score sync: the score header was not found on this page'); }
      } else if (header) {
        setIssue(false);
      }

      if (sig !== lastSig) {
        lastSig = sig;
        console.log(`[AutoQueue] Score updated: ${live.firstScore} : ${live.secondScore}`);
        if (moved && hudApi) hudApi.scored(glanceEl);
      }
    } catch (err) {
      fails++;
      if (fails >= 3) setIssue(true);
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
