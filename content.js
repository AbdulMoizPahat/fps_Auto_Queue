// --- Config ---
const SIZE_SCALE = { S: 0.9, M: 1, L: 1.2 };
const SKINS = ['carbon', 'liquid', 'minimal'];

const DEFAULTS = {
  enabled: false,     // bot on/off, persisted across refreshes
  joinTimeoutMin: 1,  // stop the bot if it can't get into the queue in this many minutes (0 = off)
  autoReady: true,
  delay: 350,
  size: 'S',
  skin: 'liquid',     // HUD look: 'carbon' | 'liquid' | 'minimal'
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
  stop: '#f87171',       // power-down sweep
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

const BASE_TRANSITION = `opacity 0.3s ease, box-shadow 0.3s ease, width 0.45s ${SPRING_SOFT}, filter 0.3s ease, bottom 0.2s ease, border-color 0.3s ease, transform 0.35s ${SPRING}, border-radius 0.3s ease, backdrop-filter 0.3s ease`;
const TICKS = 12;     // segments in the reactor ring (join-timeout countdown)

// --- State ---
let settings = { ...DEFAULTS };
let isBotEnabled = DEFAULTS.enabled;
let isAutoReadyEnabled = DEFAULTS.autoReady;
let clickIntervalMs = DEFAULTS.delay;
let lastClickTime = 0;
let hasClickedReadyUp = false;
let joinDeadline = null;  // timestamp when the join timeout stops the bot
let leftQueueSeen = false;
let banCount = 0;
let pauseReason = null;   // true for a few seconds after an auto-pause (keeps the HUD open so the reason is seen)
let pauseAt = 0;          // when the bot last auto-paused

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

// Plain-English second line under the status (open card only)
const SUBS = {
  'PAUSED': 'Tap to start · hold for settings',
  'STANDBY': 'Waiting for the Play button',
  'JOINING QUEUE...': () => `Clicking Play every ${clickIntervalMs}ms`,
  'IN QUEUE': () => (isAutoReadyEnabled ? 'Searching · auto-ready is on' : 'Searching · you press Ready'),
  'READY UP (MANUAL)': 'Click Ready Up yourself',
  'READIED UP': 'Ready clicked for you',
  'WAITING ON PLAYERS': 'Waiting for the others',
  'ACTIVE ELSEWHERE': 'Another tab clicks Play · tap the eye to take over',
  'PLAY HUB': 'Pick a queue · bot ignores this page',
  'MATCH FINISHED': 'This match is over',
  'BANNED (PAUSED)': 'The site says you are banned',
  'LEFT QUEUE (PAUSED)': 'You left the queue',
  'JOIN TIMEOUT (PAUSED)': 'Could not get in in time'
};

// Status icon: spinner while busy, tick when done, none otherwise (the ring dot already pulses)
function statusGlyph(text) {
  if (/JOINING|WAITING/.test(text)) return 'spin';
  if (text === 'IN QUEUE' || /MANUAL/.test(text)) return 'pulse';
  if (/READIED|FINISHED/.test(text)) return '✓';
  return '';
}

// Short labels so the header never truncates
const PILL_LABELS = {
  'LEFT QUEUE (PAUSED)': 'LEFT QUEUE',
  'BANNED (PAUSED)': 'BANNED',
  'JOIN TIMEOUT (PAUSED)': 'TIMED OUT',
  'WAITING ON PLAYERS': 'WAITING',
  'READY UP (MANUAL)': 'READY UP!',
  'JOINING QUEUE...': 'JOINING...',
  'PICKING PLAYERS': 'PICKING',
  'MATCH FINISHED': 'FINISHED',
  'ACTIVE ELSEWHERE': 'ELSEWHERE',
};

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
ICONS.zap = '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>';
ICONS.drop = '<path d="M12 2.7l5.7 5.7a8 8 0 1 1-11.4 0z"/>';
ICONS.size = '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>';
ICONS.check = '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16 9.5"/>';
ICONS.timer = '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M9.5 2h5"/>';
ICONS.trophy = '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>';
const svgIcon = (inner) => `<svg viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;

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

// True refraction for the Liquid skin: a displacement map (red = push sideways, green = push up/down, strongest at the rim)
// bends the page behind the glass edge like a thick lens. Chromium only; elsewhere the skin stays a plain blur.
const REFRACT_MAP = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none"><defs>' +
  '<linearGradient id="x" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="rgb(255,0,0)"/><stop offset=".14" stop-color="rgb(128,0,0)"/><stop offset=".86" stop-color="rgb(128,0,0)"/><stop offset="1" stop-color="rgb(0,0,0)"/></linearGradient>' +
  '<linearGradient id="y" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="rgb(0,255,0)"/><stop offset=".14" stop-color="rgb(0,128,0)"/><stop offset=".86" stop-color="rgb(0,128,0)"/><stop offset="1" stop-color="rgb(0,0,0)"/></linearGradient></defs>' +
  '<rect width="100" height="100" fill="#000"/><rect width="100" height="100" fill="url(#x)"/>' +
  '<rect width="100" height="100" fill="url(#y)" style="mix-blend-mode:screen"/></svg>'
);
const REFRACT_SVG = '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><filter id="aq-refract" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">' +
  `<feImage href="${REFRACT_MAP}" x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="m"/>` +
  // prismatic rim: red, green and blue are bent by slightly different amounts, so the glass edge splits into a thin spectrum
  [['r', 22, '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0'], ['g', 28, '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0'], ['b', 34, '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0']]
    .map(([c, sc, m]) => `<feDisplacementMap in="SourceGraphic" in2="m" scale="${sc}" xChannelSelector="R" yChannelSelector="G" result="d${c}"/><feColorMatrix in="d${c}" type="matrix" values="${m}" result="${c}"/>`).join('') +
  '<feBlend in="r" in2="g" mode="screen" result="rg"/><feBlend in="rg" in2="b" mode="screen"/></filter></svg>';

// HUD stylesheet (lives inside the Shadow DOM, so site CSS can't touch it and vice versa)
const HUD_CSS = `
*{box-sizing:border-box}
[hidden]{display:none!important}
button{font:inherit;color:inherit;background:none;border:none;padding:0;cursor:pointer;
  transition:transform .35s ${SPRING},translate .15s ease,background-color .15s ease,border-color .15s ease,color .15s ease,filter .15s ease,box-shadow .15s ease}
button:active{transform:scale(.94);transition-duration:.08s}
button:focus-visible{outline:2px solid var(--tone);outline-offset:2px}
.num{font-variant-numeric:tabular-nums;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:800;font-size:12px}

.hud{--tone:#ef4444;--hl:rgba(255,255,255,.12);--r:28px;position:fixed;z-index:9999999;width:250px;overflow:hidden;
  background:${GRAIN},linear-gradient(180deg,rgba(255,255,255,.05),rgba(255,255,255,0) 45%),rgba(13,17,23,.95);backdrop-filter:blur(12px) saturate(1.5);
  border:1px solid rgba(255,255,255,.1);border-radius:var(--r);
  box-shadow:inset 0 1px 0 var(--hl),0 2px 6px rgba(0,0,0,.35),var(--sx,0px) 12px 32px rgba(0,0,0,.6);
  font:12px Inter,-apple-system,system-ui,sans-serif;color:#e2e8f0;user-select:none;
  transition:${BASE_TRANSITION}}

/* cursor is on the site's side toolbar next to the HUD: step aside so the site's tooltips are readable */
.hud.ghost{opacity:0!important;pointer-events:none!important}
.hud.run{--hl:color-mix(in srgb,var(--tone) 55%,transparent)}


/* header: the eye is the whole HUD */
.hdr{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:30px 10px 12px;transition:padding .28s ease}
.ring{position:relative;display:flex;flex-shrink:0;width:88px;height:88px;cursor:pointer;transition:width .35s ${SPRING_SOFT},height .35s ${SPRING_SOFT}}
.ring svg{width:100%;height:100%;overflow:visible}
.ring:focus-visible{outline:2px solid var(--tone);outline-offset:3px;border-radius:50%}
.tick{stroke:rgba(255,255,255,.14);stroke-width:2.6;stroke-linecap:round;transition:stroke .25s ease,filter .25s ease}
.tick.lit{filter:drop-shadow(0 0 3px var(--rc,#38bdf8))}
.halo{fill:none;stroke:var(--tone);stroke-width:1;opacity:.3;transition:stroke .3s ease}
.ping{fill:none;stroke:var(--tone);stroke-width:1.5;opacity:0;transform-box:fill-box;transform-origin:center}

/* sentinel eye: closed while paused, opens when the bot runs, pupil follows the cursor */
.lid{transform-box:fill-box;transform-origin:center;transition:translate .14s ease-out}
.sclera{fill:url(#aqsc);stroke:var(--tone);stroke-width:1.3;vector-effect:non-scaling-stroke;transition:stroke .3s ease}
.pgroup{transition:transform .14s ease-out}
/* iris ring (tinted by the eye's tone, darker at the rim) and a fixed catch-light; hover: iris brightens, pupil shrinks a little */
.iris{opacity:.92;transition:opacity .3s ease,filter .3s ease}
.glint{fill:#fff;opacity:.85;pointer-events:none}
.hud.counting .iris,.hud.counting .glint{opacity:.3}
.hud .ring:hover .iris{opacity:1;filter:brightness(1.25)}
.hud .ring:hover .pupil{x:11.8px;y:11.8px;width:4.4px;height:4.4px;rx:2.2px}
.hud[data-skin=carbon] .ring:hover .pupil{x:13.25px;y:11.3px;width:1.5px;height:5.4px;rx:.75px}
.pupil{fill:#070b12;stroke:none;transform-box:fill-box;transform-origin:center;x:11.3px;y:11.3px;width:5.4px;height:5.4px;rx:2.7px;
  transition:fill .3s ease,opacity .25s ease,x .3s ease,y .3s ease,width .3s ease,height .3s ease,rx .3s ease}
/* carbon has a slit pupil; liquid and flat stay round */
.hud[data-skin=carbon] .pupil{x:13.05px;y:10.8px;width:1.9px;height:6.4px;rx:.95px}
/* last 10s of the join timeout: the pupil gives way to a big countdown digit */
.count{font:900 10px ui-monospace,SFMono-Regular,Menlo,monospace;fill:var(--rc,var(--tone));text-anchor:middle;dominant-baseline:central;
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

.tip{position:fixed;left:0;top:0;z-index:10000000;max-width:240px;padding:5px 8px;border-radius:6px;
  background:#0b1220;border:1px solid rgba(255,255,255,.15);box-shadow:0 4px 14px rgba(0,0,0,.6);
  color:#e2e8f0;font:600 12px/1.35 Inter,-apple-system,system-ui,sans-serif;
  pointer-events:none;opacity:0;visibility:hidden;transform:scale(.88);transform-origin:var(--ax,50%) 100%;
  transition:opacity .12s ease,transform .22s ${SPRING}}
.tip.below{transform-origin:var(--ax,50%) 0}
.tip.free{transform-origin:50% 50%}
.tip.free::after{display:none}
.tip.show{opacity:1;visibility:visible;transform:none}
.tip::after{content:'';position:absolute;left:var(--ax,50%);width:8px;height:8px;background:#0b1220;border:1px solid rgba(255,255,255,.15);transform:translateX(-50%) rotate(45deg)}
.tip:not(.below)::after{bottom:-5px;border-top:0;border-left:0}
.tip.below::after{top:-5px;border-bottom:0;border-right:0}

/* skins: the plain glass look above is the base; carbon / liquid / flat override it */
.hud[data-skin=carbon]{background:repeating-linear-gradient(45deg,rgba(255,255,255,.035) 0 2px,transparent 2px 6px),#0b0d10;
  backdrop-filter:none;border-color:rgba(255,255,255,.14)}
/* liquid: near-clear glass, bright specular rim, inner refraction shading. The slate tint is the ::before layer below,
   so its strength (--ga) can follow the page colours behind the HUD (data-bd = dark / mid / light) */
.hud[data-skin=liquid]{--ac:#7dd3fc;--ga:.3;--sa:.3;
  background:linear-gradient(135deg,rgba(255,255,255,.16),rgba(255,255,255,.03) 42%,rgba(255,255,255,.07));
  backdrop-filter:blur(20px) saturate(1.9) brightness(1.1);border-color:rgba(255,255,255,.3);
  box-shadow:inset 0 1px 1px var(--rim-t,rgba(255,255,255,.7)),inset 0 -1px 1px var(--rim-b,rgba(255,255,255,.2)),inset 1px 0 1px var(--rim-l,rgba(255,255,255,.28)),inset -1px 0 1px var(--rim-r,rgba(255,255,255,.14)),
    inset 0 14px 26px -14px var(--glow-t,rgba(255,255,255,.34)),inset 0 -16px 24px -16px rgba(0,0,0,.4),0 2px 6px rgba(0,0,0,.25),var(--sx,0px) 14px 36px rgba(0,0,0,.4)}
.hud[data-skin=liquid][data-bd=dark]{--ga:.2;--sa:.1}
.hud[data-skin=liquid][data-bd=light]{--ga:.62;--sa:.5}
.hud[data-skin=liquid]::before{content:'';position:absolute;inset:0;z-index:-1;border-radius:inherit;pointer-events:none;background:rgb(40,52,72);opacity:var(--ga,.3);transition:opacity .4s ease}
.hud[data-skin=liquid]::after{content:'';position:absolute;inset:0;border-radius:inherit;pointer-events:none;mix-blend-mode:screen;opacity:.55;
  background:radial-gradient(130% 70% at 18% -12%,rgba(255,255,255,.4),transparent 55%)}
/* true refraction: the filter in the shadow root bends the blurred page at the rim (plain blur where unsupported) */
@supports (backdrop-filter:url(#aq-refract)){
  .hud[data-skin=liquid]{backdrop-filter:blur(5px) url(#aq-refract) saturate(1.9) brightness(1.1)}
}
.hud[data-skin=liquid] .stext{font-weight:900;letter-spacing:.1em;text-shadow:0 1px 3px rgba(0,0,0,.55)}
.hud[data-skin=liquid] .ssub{color:#e2e8f0;text-shadow:0 1px 2px rgba(0,0,0,.5)}
.hud[data-skin=liquid] .tick{stroke:rgba(255,255,255,.3)}

.inner{width:100%}



/* round 4 */
.hud:not([data-skin=liquid]){--ac:#38bdf8}
.hud[data-skin=carbon]{--ac:#fbbf24}

/* round 5 */
.halo{transform-box:fill-box;transform-origin:center;transition:stroke .3s ease,opacity .3s ease,transform .3s ease,translate .14s ease-out}
.hud:hover .halo{opacity:.7;transform:scale(1.25)}
.hud[data-skin=carbon] .stext{font-weight:900;letter-spacing:.06em}
.hud[data-skin=carbon] .tick{stroke-linecap:butt}
.reset{border-radius:max(3px,calc(var(--r) - 6px))}


/* the eye is the whole HUD: tap it to start/stop, hold it for quick settings */
.hud.min:not([data-skin=carbon]){--r:30px}
.meta{display:contents}
.hud.min .meta{display:flex;align-items:center;justify-content:center;gap:6px}
.hud.orb .meta{display:none}
.hud.min .meta .hx{position:static;left:auto;top:auto;transform:none;min-width:0;padding:0;border:0;background:none;font-size:12px;letter-spacing:.1em;font-weight:800}
.hud.min .meta .tag:not([hidden])+.hx::before{content:'·';margin-right:6px;color:#94a3b8;opacity:.6}
.hud .sclera{stroke-width:2.2}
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

/* ================= round 8 ================= */

/* eye expressions: every shape has the same path structure, so the browser morphs between them */
.sclera,#aqeye path{d:path('M8.5 14Q14 8.6 19.5 14Q14 19.4 8.5 14Z')}
.sclera{transition:stroke .3s ease,d .38s cubic-bezier(.34,1.4,.64,1)}
#aqeye path{transition:d .38s cubic-bezier(.34,1.4,.64,1)}
.hud[data-eye=happy] .sclera,.hud[data-eye=happy] #aqeye path{d:path('M8.5 15.6Q14 8.2 19.5 15.6Q14 12.4 8.5 15.6Z')}
.hud[data-eye=wide] .sclera,.hud[data-eye=wide] #aqeye path{d:path('M7.4 14Q14 6.2 20.6 14Q14 21.8 7.4 14Z')}
/* faces: scanning (veto / pick / vote), looking away (other tab); no closed, half-closed or drooping lids */
.hud[data-eye=scan] .sclera,.hud[data-eye=scan] #aqeye path{d:path('M8 14Q14 7.4 20 14Q14 20.6 8 14Z')}
.hud[data-eye=away] .pgroup{transform:translate(2.3px,-.9px)!important}
.hud[data-eye=radar] .pupil{animation:aq-radar 2.6s ease-in-out infinite}
.hud[data-eye=scan] .pupil{animation:aq-radar 1.3s ease-in-out infinite}
@keyframes aq-radar{0%,100%{translate:-2.7px 0}50%{translate:2.7px 0}}
.hud.lite .pupil{animation:none!important}

/* radial quick settings around the eye (core layout): right-click or long-press the eye */
.rad{position:absolute;inset:0;pointer-events:none;z-index:3}
.rb{position:absolute;left:50%;top:50%;width:32px;height:32px;margin:-16px 0 0 -16px;display:flex;align-items:center;justify-content:center;
  border-radius:50%;color:#e2e8f0;background:rgba(15,23,42,.94);border:1px solid rgba(255,255,255,.24);
  box-shadow:0 3px 10px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.2);
  translate:0 0;scale:.3;opacity:0;visibility:hidden;pointer-events:none;
  transition:translate .4s ${SPRING},scale .4s ${SPRING},opacity .16s ease,visibility .4s,background-color .15s ease,border-color .15s ease,color .15s ease}
.rb::before{content:'';position:absolute;inset:-6px;border-radius:50%}
.rb svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.hud.rad-open .rb{translate:var(--x) var(--y);scale:1;opacity:1;visibility:visible;pointer-events:auto;transition-delay:calc(var(--i) * 22ms)}
.rb:hover{background:color-mix(in srgb,var(--ac) 30%,rgba(15,23,42,.96));border-color:var(--ac);color:var(--ac)}
.rb.on{color:#4ade80;border-color:rgba(74,222,128,.65);background:rgba(34,197,94,.26)}
.rb.off{color:#f87171;border-color:rgba(248,113,113,.6);background:rgba(239,68,68,.24)}
/* weapon wheel: while you hold and flick, the icon you are pointing at lights up and grows */
.hud .rb.aim{background:color-mix(in srgb,var(--ac) 30%,rgba(15,23,42,.96));border-color:var(--ac);color:var(--ac)}
.hud.rad-open .rb.aim{scale:1.2;transition-delay:0s}
.hud.rad-open .status,.hud.rad-open .hx{opacity:.12;pointer-events:none}
.status,.hx{transition:opacity .2s ease}

/* sub-rings: an icon with options (speed, skin, size, effects) fans a second ring of choices out past the first.
   The HUD stops clipping while the ring is open so the choices can reach past its edge. */
.hud.rad-open{overflow:visible}
.sb{position:absolute;left:50%;top:50%;width:38px;height:28px;padding:0;display:flex;align-items:center;justify-content:center;
  border-radius:14px;color:#e2e8f0;background-color:rgba(15,23,42,.96);border:1px solid rgba(255,255,255,.28);
  box-shadow:0 3px 10px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.2);
  font:800 12px/1 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;
  translate:calc(var(--px) - 50%) calc(var(--py) - 50%);scale:.3;opacity:0;visibility:hidden;pointer-events:none;
  transition:translate .34s ${SPRING},scale .34s ${SPRING},opacity .14s ease,visibility .34s,border-color .15s ease,color .15s ease}
.sb::before{content:'';position:absolute;inset:-6px;border-radius:20px}
.sb.sw{font-size:0}
.hud.rad-open .sb.shown{translate:calc(var(--x) - 50%) calc(var(--y) - 50%);scale:1;opacity:1;visibility:visible;pointer-events:auto;transition-delay:calc(var(--j) * 25ms)}
.sb:hover,.sb.aim{border-color:var(--ac);color:var(--ac)}
.hud.rad-open .sb.shown.aim{scale:1.15;transition-delay:0s}
.sb.cur{color:#4ade80;border-color:rgba(74,222,128,.75)}
.hud.sub-open .rb:not(.parent){opacity:.4}
.rb.parent{background:color-mix(in srgb,var(--ac) 30%,rgba(15,23,42,.96));border-color:var(--ac);color:var(--ac)}

/* island morph: collapsed + active = a slim capsule (eye left, label and clock right) */
.hud.min:not(.orb) .hdr{display:grid;grid-template-columns:auto auto;grid-template-areas:"ring status" "ring meta";
  column-gap:9px;row-gap:2px;align-items:center;justify-content:start;justify-items:start;padding:7px 16px 7px 8px;gap:2px 9px}
.hud.min:not(.orb) .ring{grid-area:ring;width:36px;height:36px}
.hud.min:not(.orb) .status{grid-area:status;width:auto;justify-content:flex-start;text-align:left}
.hud.min:not(.orb) .txt{align-items:flex-start}
.hud.min:not(.orb) .meta{grid-area:meta;display:flex;justify-content:flex-start}
.hud.min:not(.orb) .stext{font-size:12px}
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
.wl{font:600 12px/1.35 Inter,-apple-system,system-ui,sans-serif;color:#e2e8f0;white-space:normal}
.wl b{color:var(--tone);font-weight:800}

/* skin: flat (minimal): solid, no glow, no grain, no blur */
.hud[data-skin=minimal]{--r:14px;--ac:#94a3b8;background:#0f1319;backdrop-filter:none;border-color:rgba(255,255,255,.12);
  box-shadow:0 6px 18px rgba(0,0,0,.5)}
.hud[data-skin=minimal].min:not(.orb){--r:14px}
.hud[data-skin=minimal] .stext{font-weight:700;letter-spacing:.08em;text-shadow:none}
.hud[data-skin=minimal] .tick{stroke:rgba(255,255,255,.2)}
.hud.lite[data-skin=minimal]{background:#0f1319!important}

/* clean orb (paused): a plain dark disc with one thin grey ring: no texture, glass, glow or tick ring.
   Hover opens the eye wider and tints it green, so it reads as "tap to start" */
.hud.orb[data-skin]{background:#0f1319;backdrop-filter:none;border-color:rgba(255,255,255,.16);box-shadow:0 4px 14px rgba(0,0,0,.45)}
.hud.orb[data-skin]::before,.hud.orb[data-skin]::after{display:none}
.hud.orb .tick,.hud.orb .halo{opacity:0!important}
.hud.orb .ring:hover{--tone:#4ade80}
.hud.orb .ring:hover .sclera,.hud.orb .ring:hover #aqeye path{d:path('M7.4 14Q14 6.2 20.6 14Q14 21.8 7.4 14Z')}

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
      if (![0, 1, 2, 5].includes(settings.joinTimeoutMin)) settings.joinTimeoutMin = DEFAULTS.joinTimeoutMin;
      if (!SKINS.includes(settings.skin)) settings.skin = DEFAULTS.skin;
      if (settings.effects !== 'lite') settings.effects = 'full';
      delete settings.ambient; // ambient light was removed
      settings.score = settings.score !== false;
      settings.welcomed = settings.welcomed === true;
      isAutoReadyEnabled = settings.autoReady;
      clickIntervalMs = settings.delay;
      isBotEnabled = settings.enabled === true;
      currentStatus = isBotEnabled
        ? { text: 'STANDBY', color: STATE.standby }
        : { text: 'PAUSED', color: STATE.paused };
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
    updateHUDStatus('STANDBY', STATE.standby);
    return;
  }
  isBotEnabled = !isBotEnabled;
  pauseReason = null;
  saveSettings({ enabled: isBotEnabled });
  if (isBotEnabled) claimOwner(); // the tab you press Start in is the one that clicks Play
  if (!isBotEnabled) joinDeadline = null;
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(isBotEnabled ? 'STANDBY' : 'PAUSED', isBotEnabled ? STATE.standby : STATE.paused);
}

function pauseBot(reasonText) {
  isBotEnabled = false;
  saveSettings({ enabled: false });
  pauseReason = true;
  joinDeadline = null;
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(reasonText || 'PAUSED', STATE.off);
  if (hudApi) hudApi.shake();
  pauseAt = Date.now();
  // after 5s the HUD folds back down; hover it to read the reason, tap the eye / press START to go again
  const at = pauseAt;
  setTimeout(() => {
    if (pauseAt !== at || isBotEnabled) return;  // started again, or paused again since
    pauseReason = null;                           // fold back to the small orb; the reason stays as the status text
    if (typeof renderToggleState === 'function') renderToggleState();
    if (hudApi) hudApi.sleep();
  }, 5000);
  console.log(`[AutoQueue] Auto-paused: ${reasonText}`);
}

function updateHUDStatus(text, color) {
  if (currentStatus.text === text) return;
  currentStatus = { text, color };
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
  const lowFx = () => settings.effects === 'lite' || prefLite.matches;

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
  // the refraction filter lives in the shadow root (where the CSS uses it), plus a copy in the host's light DOM in case url(#) resolves there
  const refract = h('div', '', { innerHTML: REFRACT_SVG });
  root.append(h('style', '', { textContent: HUD_CSS }), refract, hud, tipEl);
  host.insertAdjacentHTML('beforeend', REFRACT_SVG);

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
    setTone(currentTone());
    senseBackdrop(true);
    fitWidth();
  }

  function applyEffects() {
    hud.classList.toggle('lite', lowFx());
    senseBackdrop(true);
  }

  // Backdrop-aware glass: reads the colours behind the HUD (computed styles, no canvas).
  // The middle sets the Liquid tint + text scrim (data-bd = dark / mid / light, with a little hysteresis),
  // and each edge reflects the page colour right behind it (the reflective rim: --rim-t / -b / -l / -r)
  let bdLevel = '', bdAt = 0, rimKey = '';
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
    if (!hud.isConnected || (!force && now - bdAt < 1200)) return;
    bdAt = now;
    let next = '', rim = null;
    if (settings.skin === 'liquid' && !hud.classList.contains('lite')) {
      const r = hud.getBoundingClientRect();
      const at = (fx, fy) => colorUnder(r.left + r.width * fx, r.top + r.height * fy);
      const mid = [[0.2, 0.5], [0.5, 0.5], [0.8, 0.5], [0.5, 0.85]].map(([fx, fy]) => at(fx, fy));
      const L = mid.reduce((sum, c) => sum + lumOf(c), 0) / mid.length;
      next = L > 0.62 || (bdLevel === 'light' && L > 0.57) ? 'light'
        : L < 0.35 || (bdLevel === 'dark' && L < 0.4) ? 'dark' : 'mid';
      rim = { t: at(0.5, 0.12), b: at(0.5, 0.88), l: at(0.1, 0.5), r: at(0.9, 0.5) };
    }
    if (next !== bdLevel) {
      bdLevel = next;
      if (next) hud.dataset.bd = next; else delete hud.dataset.bd;
    }
    const key = rim ? Object.values(rim).map((c) => c.map((v) => Math.round(v / 16)).join('.')).join('|') : '';
    if (key === rimKey) return;
    rimKey = key;
    const lift = (c) => c.map((v) => Math.round(v + (255 - v) * 0.55)).join(','); // lit by the page colour, then brightened like a glass edge
    const put = (name, val) => (val ? hud.style.setProperty(name, val) : hud.style.removeProperty(name));
    put('--rim-t', rim && `rgba(${lift(rim.t)},.7)`);
    put('--glow-t', rim && `rgba(${lift(rim.t)},.34)`);
    put('--rim-b', rim && `rgba(${lift(rim.b)},.2)`);
    put('--rim-l', rim && `rgba(${lift(rim.l)},.28)`);
    put('--rim-r', rim && `rgba(${lift(rim.r)},.14)`);
  }

  function applySize() {
    hud.style.transform = `scale(${SIZE_SCALE[settings.size] || 1})`;
  }

  // --- The wheel folds away on its own shortly after the cursor leaves ---
  let hovering = false;
  hud.addEventListener('mouseenter', () => { hovering = true; });
  hud.addEventListener('mouseleave', () => {
    hovering = false;
    setTimeout(() => { if (!hovering) closeRadial(); }, 1200);
  });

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
  function flashTip(el, text, ms = 1400) { clearTimeout(flashTimer); showTip(el, text); flashTimer = setTimeout(hideTip, ms); }

  function showTip(t, text = t.dataset.tip) {
    clearTimeout(warmTimer);
    warm = true;
    css(tipEl, { left: '0px', top: '0px' });
    tipEl.textContent = text;
    const vw = window.innerWidth;
    const r = t.getBoundingClientRect();
    const tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
    if (radialOpen && wheel && t.closest('.rb, .sb')) {
      // wheel tooltip: sits out past the option ring, in the direction of the icon, so it never covers the icons or their options
      const dx = r.left + r.width / 2 - wheel.ec.x, dy = r.top + r.height / 2 - wheel.ec.y, len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len;
      const dist = WHEEL_R2 * wheel.k + 24 + Math.abs(ux) * tw / 2 + Math.abs(uy) * th / 2;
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
    const above = r.top - th - 8 >= 8;
    const top = above ? r.top - th - 8 : r.bottom + 8;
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
    if (radialOpen && !t.closest('.rb, .sb')) return; // while the wheel is open only its own tips show
    tipTarget = t;
    tipTimer = setTimeout(() => showTip(t), warm ? 0 : 300);
  });
  hud.addEventListener('mouseleave', hideTip);
  hud.addEventListener('mousedown', hideTip);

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

  function pillWidth() {
    if (hud.classList.contains('orb')) return 58; // ring 40 + padding 16 + border 2 = a perfect circle
    // capsule: eye 36 + gap 9 + the wider of (label, readout row) + paddings
    const iconW = statusIcon.el.offsetWidth > 0 ? statusIcon.el.offsetWidth + 6 : 0;
    const lab = iconW + statusText.scrollWidth;
    const mk = [...meta.children].filter((c) => c.offsetWidth > 0);
    const mw = mk.reduce((sum, c) => sum + c.offsetWidth, 0) + Math.max(0, mk.length - 1) * 6;
    return Math.max(120, Math.ceil(36 + 9 + Math.max(lab, mw) + 8 + 16 + 4));
  }

  function fitWidth(instant) {
    if (!hud.isConnected) return;
    if (instant) hud.style.transition = 'none';
    hud.style.width = collapsed() ? `${pillWidth()}px` : '';
    if (instant) { void hud.offsetWidth; hud.style.transition = ''; }
  }

  // Orb: paused + collapsed (and not just auto-paused) = just the ring
  function syncOrb() {
    hud.classList.toggle('orb', collapsed() && !isBotEnabled && !pauseReason);
  }

  // --- Header: the eye + status ---
  const header = h('div', 'hdr');

  const ring = h('span', 'ring', { tip: 'Tap: start / stop · Hold: settings' });
  // Keyboard: the eye is a focusable button. Tab to it, Enter or Space starts / stops, Shift+Enter opens the quick-settings ring
  ring.tabIndex = 0;
  ring.setAttribute('role', 'button');
  ring.setAttribute('aria-label', 'Queue bot');
  ring.addEventListener('keydown', (e) => {
    if (e.target !== ring || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); if (radialOpen) closeRadial(); else openRadial(); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleBot(); }
  });
  let longPressed = false, pressTimer = null, pressAt = null, radialOpen = false, radBtns = null;
  let wheelHeld = false; // true from the moment a hold opens the quick-settings ring until you let go (weapon wheel)
  let holdAnim = null, arcAnim = null, holdFx = null;
  const cancelPress = () => {
    clearTimeout(pressTimer);
    clearTimeout(holdFx);
    pressAt = null;
    if (holdAnim) { holdAnim.cancel(); holdAnim = null; }
    if (arcAnim) { arcAnim.cancel(); arcAnim = null; }
  };
  ring.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.rb, .sb')) return;
    pressAt = { x: e.clientX, y: e.clientY };
    // a tap shows nothing: the hold feedback (eye presses in, thin arc fills) only starts once it is clearly a hold
    holdFx = setTimeout(() => {
      if (!pressAt) return;
      if (!reduceMotion) holdAnim = ring.animate([{ scale: 1 }, { scale: 0.88 }], { duration: 280, easing: 'ease-out', fill: 'forwards' });
      if (!reduceMotion && holdArc) arcAnim = holdArc.animate([{ strokeDashoffset: 100, opacity: 1 }, { strokeDashoffset: 0, opacity: 1 }], { duration: 280, easing: 'linear', fill: 'forwards' });
    }, 200);
    pressTimer = setTimeout(() => {
      longPressed = true;
      wheelHeld = true;
      if (holdAnim) { holdAnim.cancel(); holdAnim = null; }
      if (arcAnim) { arcAnim.cancel(); arcAnim = null; }
      if (!reduceMotion) ring.animate([{ scale: 0.88 }, { scale: 1 }], { duration: 320, easing: SPRING });
      openRadial();
    }, 480);
  });
  ring.addEventListener('pointerup', cancelPress);
  ring.addEventListener('pointerleave', cancelPress);
  ring.addEventListener('pointermove', (e) => {
    if (pressAt && Math.hypot(e.clientX - pressAt.x, e.clientY - pressAt.y) > 5) cancelPress();
  });
  ring.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target.closest('.rb, .sb')) return;           // radial buttons handle themselves
    if (longPressed) { longPressed = false; return; }  // the click that ends a long-press
    if (radialOpen) { closeRadial(); return; }
    toggleBot();
  });
  const tickMarks = Array.from({ length: TICKS }, (_, i) => `<line class="tick" x1="14" y1="1.5" x2="14" y2="4.5" transform="rotate(${i * (360 / TICKS)} 14 14)"/>`).join('');
  const EYE = 'M8.5 14Q14 8.6 19.5 14Q14 19.4 8.5 14Z';
  ring.innerHTML = `<svg viewBox="0 0 28 28" aria-hidden="true">${tickMarks}<defs><radialGradient id="aqsc" cx=".5" cy=".5" r=".62"><stop offset="0" stop-color="#fff" stop-opacity=".2"/><stop offset=".65" stop-color="#fff" stop-opacity=".08"/><stop offset="1" stop-color="#000" stop-opacity=".4"/></radialGradient><radialGradient id="aqir" cx=".5" cy=".5" r=".5"><stop offset="0" style="stop-color:var(--tone)" stop-opacity=".8"/><stop offset=".7" style="stop-color:var(--tone)" stop-opacity=".6"/><stop offset="1" stop-color="#000" stop-opacity=".7"/></radialGradient><radialGradient id="aqsh" cx=".5" cy=".5" r=".5"><stop offset=".25" stop-color="#fff" stop-opacity=".4"/><stop offset=".75" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><clipPath id="aqeye"><path d="${EYE}"/></clipPath><circle class="halo" cx="14" cy="14" r="6.5"/><circle class="holdarc" cx="14" cy="14" r="8.4" pathLength="100" transform="rotate(-90 14 14)"/><circle class="ping" cx="14" cy="14" r="4"/><g class="lid"><g><path class="sclera" d="${EYE}"/><g clip-path="url(#aqeye)"><g class="pgroup"><circle class="iris" cx="14" cy="14" r="4.7" fill="url(#aqir)"/><circle class="iris" cx="14" cy="14" r="4.7" fill="url(#aqsh)"/><rect class="pupil" x="11.3" y="11.3" width="5.4" height="5.4" rx="2.7"/></g><circle class="glint" cx="12.4" cy="12.3" r=".95"/></g></g></g><text class="count" x="14" y="14"></text></svg>`;
  const rad = h('div', 'rad');
  ring.append(rad);
  const ticks = [...ring.querySelectorAll('.tick')];
  const pulseDot = ring.querySelector('.pupil');
  const pupilGroup = ring.querySelector('.pgroup');
  const ringPing = ring.querySelector('.ping');
  const holdArc = ring.querySelector('.holdarc');
  const lidEl = ring.querySelector('.lid');
  const haloEl = ring.querySelector('.halo');
  const countEl = ring.querySelector('.count');

  const statusWrap = h('div', 'status');
  const statusIcon = makeStatusIcon(12);
  const txt = h('div', 'txt');
  const statusText = h('span', 'stext');
  const statusSub = h('span', 'ssub');
  txt.append(statusText, statusSub);
  statusWrap.append(statusIcon.el, txt);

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
  });

  const arTag = h('span', 'hx tag', { innerText: 'AUTO', tip: 'Auto-Ready is ON: the bot clicks Ready Up for you' });
  const hdrTimer = h('span', 'hx num');

  const meta = h('div', 'meta');
  meta.append(arTag, hdrTimer);
  header.append(ring, statusWrap, meta);

  // --- Sentinel eye: pupil follows the cursor (with a little depth) ---
  let eyeAt = 0, eyeRect = null, eyeRectAt = 0, eyeX = 0, eyeY = 0;
  const scripted = () => /^(radar|scan|away)$/.test(hud.dataset.eye); // faces that animate the pupil themselves
  const gazing = () => isBotEnabled && !reduceMotion && currentStatus.text === 'READY UP (MANUAL)';

  // Point the pupil at (x, y); the eye shape and halo drift by smaller amounts, so the eye reads as 3D
  function aim(x, y, r) {
    const dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2);
    const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 160);
    const px = Math.round((dx / d) * 2.4 * k * 4) / 4, py = Math.round((dy / d) * 1.1 * k * 4) / 4;
    if (px === eyeX && py === eyeY) return;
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

  window.addEventListener('pointermove', (e) => {
    if (reduceMotion || !isBotEnabled || scripted() || gazing() || e.timeStamp - eyeAt < 40) return;
    eyeAt = e.timeStamp;
    if (!eyeRect || e.timeStamp - eyeRectAt > 400) { eyeRect = ring.getBoundingClientRect(); eyeRectAt = e.timeStamp; }
    aim(e.clientX, e.clientY, eyeRect);
  }, { signal });

  // READY UP (MANUAL): the pupil looks at the site's real Ready Up button
  let gazeTimer = null;
  function syncGaze() {
    const on = gazing();
    if (on && !gazeTimer) {
      const look = () => {
        const b = findReadyButton();
        if (!b) return;
        const q = b.getBoundingClientRect();
        aim(q.left + q.width / 2, q.top + q.height / 2, ring.getBoundingClientRect());
      };
      look();
      gazeTimer = setInterval(look, 250);
    } else if (!on && gazeTimer) {
      clearInterval(gazeTimer);
      gazeTimer = null;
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
    if (flash) flashTip(ring, `Auto-Ready ${isAutoReadyEnabled ? 'ON' : 'OFF'}`);
  }

  // First-run welcome card: the HUD stays open with it until you tap GOT IT (remembered)
  const welcome = h('div', 'welcome');
  welcome.append(h('div', 'shead', { textContent: 'WELCOME' }));
  ['<b>Tap</b> the eye to start / stop', '<b>Hold</b> it, flick to an icon: every setting is on the wheel', '<b>Middle-click</b> toggles Auto-Ready']
    .forEach((html) => welcome.append(h('div', 'wl', { innerHTML: html })));
  const welcomeActs = h('div', 'acts');
  const welcomeBtn = h('button', 'reset pop', { textContent: 'GOT IT' });
  welcomeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    saveSettings({ welcomed: true });
    welcome.hidden = true;
    applyMinimized();
  });
  welcomeActs.append(welcomeBtn);
  welcome.append(welcomeActs);
  welcome.hidden = settings.welcomed;

  function shake() {
    if (reduceMotion) return;
    hud.animate([{ translate: '0px' }, { translate: '-6px' }, { translate: '5px' }, { translate: '-3px' }, { translate: '2px' }, { translate: '0px' }], { duration: 380, easing: 'ease-out' });
  }

  // A round was scored: one gold pass of light around the ring plus a ping from the eye
  function scored() {
    sweep(STATE.score);
    if (!reduceMotion) ringPing.animate([{ transform: 'scale(1)', opacity: 0.8 }, { transform: 'scale(3)', opacity: 0 }], { duration: 650, easing: 'ease-out' });
  }

  // Manual ready-up: the HUD hops gently every 2s until you click Ready Up
  let nudgeTimer = null;
  function hop() {
    hud.animate([{ translate: '0 0' }, { translate: '0 -7px' }, { translate: '0 0' }, { translate: '0 -3px' }, { translate: '0 0' }], { duration: 650, easing: 'ease-out' });
  }
  function syncNudge() {
    const on = currentStatus.text === 'READY UP (MANUAL)' && !reduceMotion;
    if (on && !nudgeTimer) { hop(); nudgeTimer = setInterval(hop, 2000); }
    else if (!on && nudgeTimer) { clearInterval(nudgeTimer); nudgeTimer = null; }
  }

  // Plain-English second line under the status
  function renderSub() {
    let s = SUBS[currentStatus.text];
    if (typeof s === 'function') s = s();
    statusSub.textContent = s || 'Match in progress';
    statusWrap.dataset.tip = `${currentStatus.text} \u00b7 ${statusSub.textContent}`; // the plain-English line is the pill's tooltip
  }

  // The eye's face for the current state
  function eyeState() {
    const t = currentStatus.text;
    if (!isBotEnabled) return 'idle';
    if (/JOINING/.test(t)) return 'idle';
    if (t === 'IN QUEUE') return 'radar';
    if (/READY UP/.test(t)) return 'wide';
    if (/READIED/.test(t)) return 'happy';
    if (t === 'ACTIVE ELSEWHERE') return 'away';
    if (/VETO|PICKING|SERVER/.test(t)) return 'scan';
    return 'idle';
  }

  function renderStatus(flash) {
    if (currentStatus.text !== 'READY UP (MANUAL)') { manualSince = 0; slowReady = false; }
    else if (!manualSince) manualSince = Date.now();
    const tone = currentTone();
    const label = PILL_LABELS[currentStatus.text] || currentStatus.text;
    setTone(tone);
    const eye = eyeState();
    if (hud.dataset.eye !== eye) {
      hud.dataset.eye = eye;
      if (/^(radar|scan|away)$/.test(eye)) resetEye();
      eyeX = eyeY = 0;
    }
    syncNudge();
    syncGaze();
    statusText.innerText = label;
    renderSub();
    const glyph = statusGlyph(currentStatus.text);
    statusIcon.set(glyph === 'pulse' ? '' : glyph, tone);
    fitWidth();

    if (flash) {
      if (!reduceMotion) ringPing.animate([{ transform: 'scale(1)', opacity: 0.8 }, { transform: 'scale(3)', opacity: 0 }], { duration: 650, easing: 'ease-out' });
      if (!reduceMotion) statusText.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
      if (!/PAUSED|STANDBY/.test(currentStatus.text)) sweep(tone);
      if (currentStatus.text === 'IN QUEUE' && !reduceMotion) ring.animate([{ transform: 'scale(1)' }, { transform: 'scale(.72)', offset: 0.35 }, { transform: 'scale(1.1)', offset: 0.7 }, { transform: 'scale(1)' }], { duration: 480, easing: 'ease-out' });
      if (/READY UP|READIED/.test(currentStatus.text)) dilate();
    }
  }

  let wasOn = false;
  renderToggleState = function () {
    if (isBotEnabled && !wasOn) bootUp();
    else if (!isBotEnabled && wasOn) sweep(STATE.stop, true);
    wasOn = isBotEnabled;
    ring.setAttribute('aria-pressed', String(isBotEnabled));
    hud.classList.toggle('off', !isBotEnabled && !pauseReason);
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
    lastCount = n;
    hud.classList.toggle('counting', n > 0);
    if (!n) return;
    countEl.textContent = String(n);
    if (!reduceMotion) countEl.animate([{ transform: 'scale(1.45)' }, { transform: 'none' }], { duration: 280, easing: 'ease-out' });
  }

  let lastTimerKey = null;
  let lastRingKey = '';
  let lastLit = 0;

  const popTick = (t, delay) => t.animate(
    [{ stroke: '#fff', strokeWidth: 4, filter: 'drop-shadow(0 0 4px #fff)' }, { stroke: 'rgba(255,255,255,.14)', strokeWidth: 2.6, filter: 'none' }],
    { duration: 450, delay, easing: 'ease-out' }
  );

  // One pass of light around the ring (boot-up, ready sweep, power-down)
  function sweep(color, reverse) {
    if (reduceMotion) return;
    ticks.forEach((t, i) => t.animate([
      { stroke: 'rgba(255,255,255,.14)', strokeWidth: 2.6, filter: 'none' },
      { stroke: color, strokeWidth: 3.6, filter: `drop-shadow(0 0 4px ${color})`, offset: 0.2 },
      { stroke: 'rgba(255,255,255,.14)', strokeWidth: 2.6, filter: 'none' }
    ], { duration: 520, delay: (reverse ? TICKS - 1 - i : i) * 45, easing: 'ease-out' }));
  }

  function bootUp() {
    if (reduceMotion) return;
    sweep(STATE.boot);
    hud.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
  }

  function renderTimer(force) {
    let text = null;
    let secs = null;
    let urgent = false;
    let lit = 0;
    let frac = 1;
    if (joinDeadline !== null) {
      const ms = joinDeadline - Date.now();
      secs = Math.max(0, Math.ceil(ms / 1000));
      text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      urgent = secs <= 10;
      lit = Math.ceil(Math.max(0, Math.min(1, ms / (settings.joinTimeoutMin * 60000))) * TICKS);
      frac = Math.round(Math.max(0, Math.min(1, ms / (settings.joinTimeoutMin * 60000))) * 20) / 20;
    }
    const slow = manualSince > 0 && Date.now() - manualSince > 20000;
    if (slow !== slowReady) { slowReady = slow; setTone(currentTone()); }
    // (the countdown ring and digit below carry the urgency)
    syncCount(secs !== null && secs > 0 && secs <= 10 ? secs : 0);
    // sky -> amber -> red as the join timeout drains
    const ringColor = urgent ? STATE.off
      : frac > 0.5 ? STATE.queue
      : frac > 0.2 ? mixHex(STATE.joining, STATE.queue, (frac - 0.2) / 0.3)
      : mixHex(STATE.off, STATE.joining, frac / 0.2);
    const ringKey = `${lit}|${ringColor}`;
    if (ringKey !== lastRingKey) {
      lastRingKey = ringKey;
      ring.style.setProperty('--rc', ringColor);
      if (!reduceMotion && lit < lastLit) {
        for (let i = TICKS - lastLit; i < TICKS - lit; i++) popTick(ticks[i], (i - (TICKS - lastLit)) * 30);
      }
      lastLit = lit;
      ticks.forEach((t, i) => {
        const on = i >= TICKS - lit;
        t.style.stroke = on ? ringColor : '';
        t.classList.toggle('lit', on);
      });
    }
    const key = `${text}|${clickIntervalMs}`;
    if (!force && key === lastTimerKey) return;
    lastTimerKey = key;

    hdrTimer.textContent = text || `${clickIntervalMs}ms`;
    if (hud.classList.contains('min')) fitWidth();
    const hot = urgent ? STATE.off : STATE.joining;
    hdrTimer.style.color = text ? hot : STATE.queue;
  }

  let revealing = false;
  function skinReveal(from) {
    if (reduceMotion || revealing) return applySkin();
    const snap = (z) => {
      const cs = getComputedStyle(hud);
      const d = h('div');
      css(d, { position: 'absolute', inset: '0', zIndex: z, pointerEvents: 'none', backgroundImage: cs.backgroundImage, backgroundColor: cs.backgroundColor });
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
  const setTimeoutMin = (v) => { saveSettings({ joinTimeoutMin: v }); joinDeadline = null; };
  const setScore = (v) => { saveSettings({ score: v }); };
  const setSkin = (v, from) => { saveSettings({ skin: v }); skinReveal(from); };
  function updateActiveSpeed(ms, persist = true) {
    clickIntervalMs = ms;
    if (persist) saveSettings({ delay: ms });
    renderSub();
    renderTimer(true);
  }
  function resetAll() {
    const patch = {};
    ['autoReady', 'delay', 'size', 'joinTimeoutMin', 'skin', 'effects', 'score'].forEach((k) => { patch[k] = DEFAULTS[k]; });
    saveSettings(patch);
    isAutoReadyEnabled = settings.autoReady;
    clickIntervalMs = settings.delay;
    joinDeadline = null;
    refresh();
  }

  // --- The wheel: hold the eye (or right-click it) and every setting is one flick away ---
  const SKIN_NAMES = { carbon: 'Carbon', liquid: 'Liquid', minimal: 'Flat' };
  const SKIN_SWATCH = {
    carbon: 'repeating-linear-gradient(45deg,#3a3d42 0 2px,#0b0d10 2px 5px)',
    liquid: 'linear-gradient(135deg,#d7f0ff,#4f7399)',
    minimal: 'linear-gradient(#1a2029,#1a2029)',
  };
  const WHEEL_R1 = 80, WHEEL_R2 = 124; // icon ring / option ring radius in HUD px (the HUD size scale is applied on top)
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
    { icon: 'zap', name: 'Speed', sub: { cur: () => clickIntervalMs, set: (v) => updateActiveSpeed(v),
      opts: [250, 350, 500].map((v) => ({ v, t: String(v), lab: `${v}ms`, tip: `${v}ms between Play clicks` })) } },
    { icon: 'timer', name: 'Timeout', sub: { cur: () => settings.joinTimeoutMin, set: setTimeoutMin,
      opts: [{ v: 1, t: '1m' }, { v: 2, t: '2m' }, { v: 5, t: '5m' }, { v: 0, t: 'Off' }]
        .map((o) => ({ ...o, lab: o.t, tip: o.v ? `Stop if not in the queue after ${o.t}` : 'Never stop on a timeout' })) } },
    { icon: 'check', name: 'Auto-Ready', state: () => (isAutoReadyEnabled ? 'on' : 'off'), sub: onOff(() => isAutoReadyEnabled, setAutoReady, 'Auto-Ready') },
    { icon: 'trophy', name: 'Score sync', state: () => (settings.score ? 'on' : 'off'), sub: onOff(() => settings.score, setScore, 'Score sync') },
    { icon: 'drop', name: 'Skin', sub: { cur: () => settings.skin, set: (v, el) => setSkin(v, el),
      opts: SKINS.map((v) => ({ v, t: '', lab: SKIN_NAMES[v], tip: SKIN_NAMES[v], bg: SKIN_SWATCH[v] })) } },
    { icon: 'size', name: 'Size', sub: { cur: () => settings.size, set: (v) => (v === 'reset' ? resetAll() : setSize(v)),
      opts: [...[['S', 'Small'], ['M', 'Medium'], ['L', 'Large']].map(([v, tip]) => ({ v, t: v, lab: v, tip })),
        { v: 'reset', t: '\u21ba', lab: 'Reset', tip: 'Reset everything to defaults', noCycle: true }] } },
  ];
  const curLab = (it) => (it.sub.opts.find((o) => o.v === it.sub.cur()) || it.sub.opts[0]).lab;
  const cycle = (it) => {
    const o = it.sub.opts.filter((x) => !x.noCycle);
    const i = o.findIndex((x) => x.v === it.sub.cur());
    it.sub.set(o[(i + 1) % o.length].v, radBtns[RADIAL.indexOf(it)]);
  };

  radBtns = RADIAL.map((it, i) => {
    const b = h('button', 'rb');
    b.innerHTML = svgIcon(ICONS[it.icon]);
    b.style.setProperty('--i', String(i));
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      cycle(it);
      refreshRadial();
      flashTip(b, `${it.name}: ${curLab(it)}`); // say what it changed to
      if (!reduceMotion) b.animate([{ scale: 1 }, { scale: 1.28 }, { scale: 1 }], { duration: 260, easing: 'ease-out' });
    });
    // hover an icon and its sub-ring fans out
    b.addEventListener('pointerenter', () => {
      clearTimeout(subCloseTimer);
      if (wheelHeld || subIdx === i) return;
      clearTimeout(subOpenTimer);
      subOpenTimer = setTimeout(() => openSub(i), 260);
    });
    b.addEventListener('pointerleave', () => { clearTimeout(subOpenTimer); armSubClose(); });
    rad.append(b);
    return b;
  });

  // The sub-ring: four reusable option buttons (Timeout has four); positions are set when it opens
  const subBtns = [0, 1, 2, 3].map((j) => {
    const b = h('button', 'sb');
    b.style.setProperty('--j', String(j));
    b.addEventListener('pointerenter', () => clearTimeout(subCloseTimer));
    b.addEventListener('pointerleave', armSubClose);
    b.addEventListener('click', (e) => { e.stopPropagation(); pickSub(j); });
    rad.append(b);
    return b;
  });

  // The longest run of directions in which a (2*hw x 2*hh) box, R px out from the eye, stays on screen.
  // That is how the wheel always opens toward the page, whichever corner the HUD sits in.
  function freeArc(ec, k, R, hw, hh, skip) {
    // the right side stops where the HUD docks, so the wheel never opens over the site's right toolbar (or an open drawer)
    const vw = document.documentElement.clientWidth - Math.max(0, edgeR(panelR) - 12), vh = document.documentElement.clientHeight, m = 8;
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

  function layoutWheel() {
    const r = ring.getBoundingClientRect();
    rad.style.scale = String(1 / (SIZE_SCALE[settings.size] || 1)); // the wheel keeps the same real size whatever the HUD size (S / M / L)
    const k = 1;
    const ec = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    // the eye sits at the left of the capsule: never open the ring over the capsule (directions pointing right)
    const skip = hud.classList.contains('orb') ? null : (d) => Math.cos(toRad(d)) > 0.35;
    const gaps = RADIAL.length - 1;
    const A = freeArc(ec, k, WHEEL_R1, 16, 16, skip);
    const step = Math.max(24, Math.min(34, A.len / gaps)); // 34 degrees apart at most, 24 at least: they never touch
    const start = A.start + (A.len - gaps * step) / 2;
    const angles = RADIAL.map((_, i) => start + i * step);
    wheel = { ec, k, step, angles, arcB: freeArc(ec, k, WHEEL_R2, 19, 14, skip) };
    radBtns.forEach((b, i) => {
      b.style.setProperty('--x', `${Math.round(Math.cos(toRad(angles[i])) * WHEEL_R1)}px`);
      b.style.setProperty('--y', `${Math.round(Math.sin(toRad(angles[i])) * WHEEL_R1)}px`);
    });
  }

  function refreshSub() {
    if (subIdx < 0) return;
    const s = RADIAL[subIdx].sub, cur = s.cur();
    subBtns.forEach((b, j) => b.classList.toggle('cur', !!s.opts[j] && s.opts[j].v === cur));
  }

  // Options sit on a second ring outside the icons, evenly spaced (~44px), centred on their icon as far as the screen allows
  function openSub(i) {
    if (!radialOpen || !wheel || subIdx === i) return;
    const s = RADIAL[i].sub, n = s.opts.length, A = wheel.arcB;
    clearTimeout(subCloseTimer);
    subIdx = i;
    let delta = (2 * Math.asin(22 / WHEEL_R2) * 180) / Math.PI;
    if ((n - 1) * delta > A.len) delta = A.len / (n - 1);
    const span = (n - 1) * delta, mid = A.start + A.len / 2, pa = wheel.angles[i];
    const lim = Math.max(0, A.len / 2 - span / 2);
    const dc = Math.max(-lim, Math.min(lim, wrap180(pa - mid)));
    subBtns.forEach((b, j) => {
      const o = s.opts[j];
      b.classList.toggle('shown', !!o);
      if (!o) return;
      const a = toRad(mid + dc + (j - (n - 1) / 2) * delta);
      b.style.setProperty('--px', `${Math.round(Math.cos(toRad(pa)) * WHEEL_R1)}px`); // starts at its icon...
      b.style.setProperty('--py', `${Math.round(Math.sin(toRad(pa)) * WHEEL_R1)}px`);
      b.style.setProperty('--x', `${Math.round(Math.cos(a) * WHEEL_R2)}px`);          // ...and fans out to here
      b.style.setProperty('--y', `${Math.round(Math.sin(a) * WHEEL_R2)}px`);
      b.textContent = o.t;
      b.classList.toggle('sw', !!o.bg);
      b.style.backgroundImage = o.bg || '';
      b.dataset.tip = b.ariaLabel = o.tip;
    });
    radBtns.forEach((b, k) => b.classList.toggle('parent', k === i));
    hud.classList.add('sub-open');
    refreshSub();
  }

  function closeSub() {
    clearTimeout(subOpenTimer);
    clearTimeout(subCloseTimer);
    if (subIdx < 0) return;
    subIdx = -1;
    hud.classList.remove('sub-open');
    subBtns.forEach((b) => b.classList.remove('shown', 'aim'));
    radBtns.forEach((b) => b.classList.remove('parent'));
  }

  function armSubClose() {
    clearTimeout(subCloseTimer);
    if (subIdx >= 0 && !wheelHeld) subCloseTimer = setTimeout(closeSub, 400);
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

  function pickSub(j) {
    const p = subIdx;
    if (p < 0) return;
    const it = RADIAL[p], o = it.sub.opts[j];
    if (!o) return;
    it.sub.set(o.v, subBtns[j]);
    refreshRadial();
    flashTip(radBtns[p], o.v === 'reset' ? 'Reset to defaults' : `${it.name}: ${curLab(it)}`);
    closeSub();
  }

  function refreshRadial() {
    if (!radBtns) return;
    radBtns.forEach((b, i) => {
      const it = RADIAL[i];
      b.dataset.tip = b.ariaLabel = `${it.name}: ${curLab(it)}`;
      const st = it.state && it.state();
      b.classList.toggle('on', st === 'on');
      b.classList.toggle('off', st === 'off');
      if (tipTarget === b) showTip(b);
    });
    refreshSub();
  }

  function openRadial() {
    if (radialOpen) return;
    radialOpen = true;
    hideTip();
    layoutWheel();
    refreshRadial();
    hud.classList.add('rad-open');
  }

  function closeRadial() {
    if (!radialOpen) return;
    closeSub();
    radialOpen = false;
    wheel = null;
    hud.classList.remove('rad-open');
  }

  window.addEventListener('mousedown', (e) => {
    if (radialOpen && !e.composedPath().includes(ring)) closeRadial();
  }, { signal });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeRadial();
  }, { signal });

  // Weapon wheel: hold the eye, flick toward an icon (it lights up), release to apply it.
  // Rest on an icon for a moment and its option ring fans out: flick on to an option and release to set it directly.
  // Releasing near the eye or away from every icon just leaves the ring open.
  function wheelIndex(x, y) {
    if (!wheel) return -1;
    const dx = x - wheel.ec.x, dy = y - wheel.ec.y;
    if (Math.hypot(dx, dy) < Math.max(12, 18 * wheel.k)) return -1;
    const a = (Math.atan2(dy, dx) * 180) / Math.PI;
    let best = -1, bd = wheel.step * 0.75;
    wheel.angles.forEach((t, i) => {
      const d = Math.abs(wrap180(a - t));
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }
  const outerZone = (x, y) => !!wheel && subIdx >= 0 && Math.hypot(x - wheel.ec.x, y - wheel.ec.y) > (WHEEL_R1 + 18) * wheel.k; // out among the options
  let aimIdx = -2; // the icon the wheel is pointing at (so the dwell timer only restarts when that changes)
  window.addEventListener('pointermove', (e) => {
    if (!wheelHeld || !radBtns || !wheel) return;
    const j = subAt(e.clientX, e.clientY);
    subBtns.forEach((b, k) => b.classList.toggle('aim', k === j));
    if (j >= 0) { radBtns.forEach((b) => b.classList.remove('aim')); return; } // pointing at an option: keep the ring as it is
    if (outerZone(e.clientX, e.clientY)) return;                              // travelling between icon and option
    const i = wheelIndex(e.clientX, e.clientY);
    radBtns.forEach((b, k) => b.classList.toggle('aim', k === i));
    if (i !== aimIdx) {
      aimIdx = i;
      clearTimeout(subOpenTimer);
      if (subIdx >= 0 && i !== subIdx) closeSub();
      if (i >= 0 && i !== subIdx) subOpenTimer = setTimeout(() => openSub(i), 200);
    }
  }, { signal });
  window.addEventListener('pointerup', (e) => {
    if (!wheelHeld) return;
    wheelHeld = false;
    aimIdx = -2;
    clearTimeout(subOpenTimer);
    radBtns.forEach((b) => b.classList.remove('aim'));
    subBtns.forEach((b) => b.classList.remove('aim'));
    const j = subAt(e.clientX, e.clientY);
    if (j >= 0) { pickSub(j); setTimeout(closeRadial, 900); return; } // released on an option: set it, then fold the ring
    const outer = outerZone(e.clientX, e.clientY);
    closeSub();
    if (outer) return;
    const i = wheelIndex(e.clientX, e.clientY);
    if (i < 0) return;
    radBtns[i].click();
    setTimeout(closeRadial, 900); // let the toast show, then fold the ring
  }, { signal });

  // Stop this HUD's loops if the site removes it and a fresh one is built
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(trackRaf);
    clearTimeout(avoidTimer);
    clearTimeout(subOpenTimer);
    clearTimeout(subCloseTimer);
    clearInterval(nudgeTimer);
    clearInterval(gazeTimer);
  });

  // --- Assemble ---
  bin.append(welcome);
  const inner = h('div', 'inner');
  inner.append(header, body);
  hud.append(inner);

  // Apply saved state, then dock to corner
  applyEffects();
  applyMinimized();
  applySize();
  applySkin();
  applyAnchor();
  document.body.appendChild(host);

  renderReadyState();
  updateActiveSpeed(clickIntervalMs, false);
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
    updateActiveSpeed(clickIntervalMs, false);
    welcome.hidden = settings.welcomed;
    refreshRadial();
  }
  function sleep() { syncOrb(); fitWidth(); }
  hudApi = { renderStatus, renderTimer, refresh, shake, sleep, scored };

  if (!reduceMotion) {
    const k = SIZE_SCALE[settings.size] || 1;
    hud.animate(
      [
        { opacity: 0, transform: `translateY(14px) scale(${k})` },
        { opacity: 1, transform: `scale(${k})` }
      ],
      { duration: 350, easing: 'ease-out' }
    );
    [...header.children].forEach((el, i) => el.animate(
      [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
      { duration: 300, delay: 150 + i * 45, easing: 'ease-out', fill: 'backwards' }
    ));
  }

  function avoidSiteUI() {
    lastAvoid = Date.now();
    if (document.hidden || !hud.isConnected) return;
    senseBackdrop(); // throttled inside: re-reads the colours behind the HUD about once a second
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
    // not while a big site panel (missions / alerts drawer) is open: the HUD already sits beside it and the cursor is meant to be there
    if (radialOpen || panelR > 0) { hud.classList.remove('ghost'); return; }
    const r = hud.getBoundingClientRect();
    hud.classList.toggle('ghost', mx > r.right + 4 && my > r.top - 50 && my < r.bottom + 50);
  };
  document.addEventListener('mousemove', (e) => {
    mx = e.clientX; my = e.clientY;
    if (!ghostRaf) ghostRaf = requestAnimationFrame(syncGhost);
  }, { passive: true, signal });
  document.documentElement.addEventListener('mouseleave', () => hud.classList.remove('ghost'), { signal });
  const siteTimer = setInterval(avoidSiteUI, 900);
  signal.addEventListener('abort', () => clearInterval(siteTimer));
  window.addEventListener('resize', avoidSiteUI, { signal });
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
let pageSnapAt = 0;
let pageSnap = { bans: 0, left: false, cancel: false, phase: 'IN MATCH' };
function pageSnapshot() {
  const now = Date.now();
  if ((domDirty && now - pageSnapAt > 250) || now - pageSnapAt > 700) {
    domDirty = false;
    pageSnapAt = now;
    const text = document.body ? document.body.innerText : '';
    const area = document.querySelector('main, .queue-container, #root, #app') || document.body;
    pageSnap = {
      bans: text.toLowerCase().split(BAN_PHRASE).length - 1,
      left: text.includes('You have left the queue'),
      cancel: (area === document.body ? text : area.innerText).includes('Cancel Search'),
      phase: detectMatchPhase(text)
    };
  }
  return pageSnap;
}

// --- Single Main Loop ---
function runTick() {
  const onMatch = window.location.pathname.includes('/match/');
  const readyBtn = findReadyButton();

  // Reset ready state whenever the modal is gone (runs regardless of bot state)
  if (!readyBtn) hasClickedReadyUp = false;

  // The join timeout only runs while the bot is actively trying to join from the queue page
  if (onMatch || readyBtn || !isBotEnabled) joinDeadline = null;

  // Match pages: only status, plus Ready Up when showing
  if (onMatch && !readyBtn) {
    if (isBotEnabled) {
      const phase = pageSnapshot().phase;
      updateHUDStatus(phase, phase === 'MATCH FINISHED' ? STATE.readied : STATE.match);
    }
    return;
  }

  const snap = pageSnapshot();

  const bans = snap.bans;
  if (bans > banCount && isBotEnabled) pauseBot('BANNED (PAUSED)');
  banCount = bans;

  const leftQueue = snap.left;
  if (leftQueue && !leftQueueSeen) {
    leftQueueSeen = true;
    if (isBotEnabled) pauseBot('LEFT QUEUE (PAUSED)');
  } else if (!leftQueue) {
    leftQueueSeen = false;
  }

  if (!isBotEnabled) return;

  // Ready-Up modal: click it instantly, once
  if (readyBtn) {
    if (!isAutoReadyEnabled) {
      updateHUDStatus('READY UP (MANUAL)', STATE.joining);
    } else if (!hasClickedReadyUp) {
      if (!isUsable(readyBtn)) return;
      readyBtn.click();
      hasClickedReadyUp = true;
      updateHUDStatus('READIED UP', STATE.readied);
      console.log('[AutoQueue] Clicked Ready Up once.');
    } else {
      updateHUDStatus('WAITING ON PLAYERS', STATE.waiting);
    }
    return;
  }

  // Already searching
  if (snap.cancel) {
    joinDeadline = null;
    updateHUDStatus('IN QUEUE', STATE.queue);
    return;
  }

  // The Play hub lists many queues: never auto-click Play there
  if (/^\/play(\/|$)/.test(window.location.pathname)) {
    joinDeadline = null;
    updateHUDStatus('PLAY HUB', STATE.standby);
    return;
  }

  // Another tab owns Play clicking
  if (!isOwner()) {
    joinDeadline = null;
    updateHUDStatus('ACTIVE ELSEWHERE', STATE.elsewhere);
    return;
  }

  // Join timeout
  const now = Date.now();
  if (joinDeadline !== null && now >= joinDeadline) {
    pauseBot('JOIN TIMEOUT (PAUSED)');
    return;
  }

  // Click Play (rate-limited)
  if (now - lastClickTime < clickIntervalMs) return;

  const playBtn = findPlayButton();
  if (playBtn) {
    if (joinDeadline === null && settings.joinTimeoutMin > 0) joinDeadline = now + settings.joinTimeoutMin * 60000;
    updateHUDStatus('JOINING QUEUE...', STATE.joining);
    playBtn.click();
    lastClickTime = now;
  } else {
    updateHUDStatus('STANDBY', STATE.standby);
  }
}

let lastIdleTick = 0;
function tick() {
  if (!isBotEnabled) {
    const t = Date.now();
    if (t - lastIdleTick < 600) return;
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
  }, 50);
}

function start() {
  createControlPanel();

  // Tab owner: claim when this tab is focused on a page with a Play button; owner pings so others know it's alive
  const claimIfPlayable = () => { if (!document.hidden && findPlayButton()) claimOwner(); };
  window.addEventListener('focus', claimIfPlayable);
  document.addEventListener('visibilitychange', claimIfPlayable);
  setInterval(() => { if (owner.id === TAB_ID && owner.t) tabChannel.postMessage(owner); }, 2000);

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
        if (hudApi) hudApi.refresh();
      }
      const on = settings.enabled === true;
      if (on === isBotEnabled) return;
      isBotEnabled = on;
      pauseReason = null;
      if (!on) joinDeadline = null;
      if (typeof renderToggleState === 'function') renderToggleState();
      updateHUDStatus(on ? 'STANDBY' : 'PAUSED', on ? STATE.standby : STATE.paused);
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

// --- Live score sync (match pages) ---
// The site shows the score from a socket that can be blocked on some networks, so it never updates by itself.
// While a match page is open, poll the same API the page uses and write the live score into the header and the map card.
// Turn it off with the SCORE row in the HUD settings.
(function liveScoreSync() {
  const POLL_MS = 5000;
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
    const v = String(value);
    if (node.nodeValue.trim() !== v) node.nodeValue = v;
  }

  // A number that just changed glows gold for a moment
  function flashNode(node) {
    const el = node && node.parentElement;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    el.animate([{ color: STATE.score, textShadow: `0 0 12px ${STATE.score}` }, {}], { duration: 900, easing: 'ease-out' });
  }

  // The big header score: the two number nodes with the largest font (the small ones are Elo gain/loss)
  function updateHeader(first, second, flashFirst, flashSecond) {
    const start = textNodes(document.body).find((n) => n.nodeValue.toLowerCase().includes('start date'));
    const header = start && climb(start, 2);
    if (!header) return null;
    const nums = textNodes(header).filter(isNum);
    const size = (n) => parseFloat(getComputedStyle(n.parentElement).fontSize) || 0;
    const top = Math.max(...nums.map(size));
    const big = nums.filter((n) => size(n) === top);
    if (big.length < 2) return header;
    setText(big[0], first);
    setText(big[1], second);
    if (flashFirst) flashNode(big[0]);
    if (flashSecond) flashNode(big[1]);
    return header;
  }

  // The score on a map card: found by its map name, skipping the header
  function updateMapCard(name, first, second, header) {
    const label = name.toLowerCase();
    const anchors = textNodes(document.body).filter((n) =>
      n.nodeValue.trim().toLowerCase() === label && !(header && header.contains(n)));
    for (const a of anchors) {
      const card = climb(a, 2);
      if (!card || (header && card.contains(header))) continue;
      const nums = textNodes(card).filter(isNum);
      setText(nums[0], first);
      setText(nums[1], second);
      return;
    }
  }

  async function sync() {
    const id = matchId();
    if (busy || document.hidden || !id || !settings.score) return;
    if (id !== lastId) { lastId = id; lastSig = ''; prevLive = null; } // new match: the first read is not a score change
    busy = true;
    try {
      const res = await fetch(`/api/v1/match-detail/${id}/overview`, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = (await res.json()).match;
      if (!data) return;

      // Final scores are already drawn by the site; only fill in while the header shows "-"
      const cs = data.scores && data.scores.challengerTeam && data.scores.challengerTeam.score;
      if (/^\d+$/.test(String(cs))) return;

      const scored = (data.maps || []).filter((m) => m.firstScore !== null && m.secondScore !== null);
      if (!scored.length) return;
      const live = scored.find((m) => !m.isFinished) || scored[scored.length - 1];

      const sig = scored.map((m) => `${m.id}:${m.firstScore}-${m.secondScore}`).join('|');
      const moved = lastSig !== '' && sig !== lastSig;
      const header = updateHeader(
        live.firstScore, live.secondScore,
        moved && prevLive && prevLive.a !== live.firstScore,
        moved && prevLive && prevLive.b !== live.secondScore
      );
      for (const m of scored) updateMapCard(m.map.name, m.firstScore, m.secondScore, header);
      prevLive = { a: live.firstScore, b: live.secondScore };
      if (sig !== lastSig) {
        lastSig = sig;
        console.log(`[AutoQueue] Score updated: ${live.firstScore} : ${live.secondScore}`);
        if (moved && hudApi) hudApi.scored();
      }
    } catch (err) {
      if (!warned) { warned = true; console.warn('[AutoQueue] Score sync problem:', err.message); }
    } finally {
      busy = false;
    }
  }

  setInterval(sync, POLL_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
})();
