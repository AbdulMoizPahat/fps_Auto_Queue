// --- Config ---
const SIZE_SCALE = { S: 0.9, M: 1, L: 1.2 };
const SKINS = ['glass', 'carbon', 'neon', 'liquid', 'holo', 'minimal'];

const DEFAULTS = {
  enabled: false,     // bot on/off, persisted across refreshes
  joinTimeoutMin: 1,  // stop the bot if it can't get into the queue in this many minutes (0 = off)
  autoReady: true,
  delay: 350,
  size: 'S',
  hudSide: 'right',   // which bottom corner the HUD is docked to: 'left' | 'right'
  skin: 'liquid',     // HUD look: 'glass' | 'carbon' | 'neon' | 'liquid' | 'holo'
  effects: 'full',    // 'full' | 'lite' (lite = no blur/grain/heavy animations)
  ambient: true,      // soft glow in the eye's colour on the page edge next to the HUD
  score: true,        // live score sync on match pages
  hintsShown: 0,      // times the "hold the eye for settings" hint has shown (stops after 3)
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

const BASE_TRANSITION = `opacity 0.3s ease, box-shadow 0.3s ease, width 0.45s ${SPRING_SOFT}, filter 0.3s ease, bottom 0.2s ease, border-color 0.3s ease, scale 0.15s ease, rotate 0.3s ${SPRING}, transform 0.35s ${SPRING}, border-radius 0.3s ease, backdrop-filter 0.3s ease`;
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

let currentStatus = { text: 'PAUSED', color: '#ef4444' };

let renderToggleState = null;
let hudApi = null;
let hudAbort = null;
let islandAwake = false;  // true while the HUD is open (hover, settings, radial, needs attention); otherwise it is the small pill / orb

// True when the HUD should show as the small pill / orb
function collapsed() {
  return !islandAwake;
}

const CLICKABLE = 'button, div[role="button"], a';
const BAN_PHRASE = 'banned from playing in queues';

// Corner insets: the right side has a site button, so leave just enough room for it
const DOCK_PAD = { left: 24, right: 72, bottom: 24 };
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
  'ACTIVE ELSEWHERE': 'Another tab is clicking Play',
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
const ICONS = {
  gear: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
};
ICONS.zap = '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>';
ICONS.drop = '<path d="M12 2.7l5.7 5.7a8 8 0 1 1-11.4 0z"/>';
ICONS.size = '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>';
ICONS.spark = '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.7 1.8 1.8.7-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7z"/>';
ICONS.check = '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16 9.5"/>';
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

// HUD stylesheet (lives inside the Shadow DOM, so site CSS can't touch it and vice versa)
const HUD_CSS = `
*{box-sizing:border-box}
[hidden]{display:none!important}
button{font:inherit;color:inherit;background:none;border:none;padding:0;cursor:pointer;
  transition:transform .35s ${SPRING},translate .15s ease,background-color .15s ease,border-color .15s ease,color .15s ease,filter .15s ease,box-shadow .15s ease}
button:active{transform:scale(.94);transition-duration:.08s}
button:focus-visible{outline:2px solid var(--tone);outline-offset:2px}
.num{font-variant-numeric:tabular-nums;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:800;font-size:11px}

.hud{--tone:#ef4444;--hl:rgba(255,255,255,.12);--r:28px;--open:1;position:fixed;z-index:9999999;width:250px;overflow:hidden;
  background:${GRAIN},linear-gradient(180deg,rgba(255,255,255,.05),rgba(255,255,255,0) 45%),rgba(13,17,23,.95);backdrop-filter:blur(12px) saturate(1.5);
  border:1px solid rgba(255,255,255,.1);border-radius:var(--r);
  box-shadow:inset 0 1px 0 var(--hl),0 2px 6px rgba(0,0,0,.35),var(--sx,0px) 12px 32px rgba(0,0,0,.6);
  font:12px Inter,-apple-system,system-ui,sans-serif;color:#e2e8f0;user-select:none;
  transition:${BASE_TRANSITION}}

.hud.off .ring,.hud.off .status{opacity:.8}
/* cursor is on the site's side toolbar next to the HUD: step aside so the site's tooltips are readable */
.hud.ghost{opacity:0!important;pointer-events:none!important}
.hud.run{--hl:color-mix(in srgb,var(--tone) 55%,transparent)}


/* heartbeat trace along the bottom edge */
.trace{position:absolute;right:0;bottom:0;width:248px;height:10px;pointer-events:none;opacity:.9;
  -webkit-mask-image:linear-gradient(90deg,transparent,#000 45%);mask-image:linear-gradient(90deg,transparent,#000 45%)}

/* rotating 1px border while joining / in queue */
.edge{position:absolute;inset:-1px;overflow:hidden;border-radius:var(--r);padding:1px;pointer-events:none;opacity:0;transition:opacity .3s ease;
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;
  mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);mask-composite:exclude}
.edge::before{content:'';position:absolute;left:50%;top:50%;width:200%;aspect-ratio:1;translate:-50% -50%;background:conic-gradient(transparent 0 65%,var(--tone))}
.hud.busy .edge{opacity:1}
.hud.busy .edge::before{animation:aq-spin 2.4s linear infinite}
@keyframes aq-spin{to{transform:rotate(360deg)}}

/* lifted while dragging */
.hud.drag{scale:1.03;box-shadow:inset 0 1px 0 var(--hl),0 4px 10px rgba(0,0,0,.4),var(--sx,0px) 22px 48px rgba(0,0,0,.7)}

/* header: the eye is the whole HUD */
.hdr{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:30px 10px 12px;cursor:grab;transition:padding .28s ease}
.ring{position:relative;display:flex;flex-shrink:0;width:88px;height:88px;cursor:pointer;transition:width .35s ${SPRING_SOFT},height .35s ${SPRING_SOFT}}
.ring svg{width:100%;height:100%;overflow:visible}
.tick{stroke:rgba(255,255,255,.14);stroke-width:2.6;stroke-linecap:round;transition:stroke .25s ease,filter .25s ease}
.tick.lit{filter:drop-shadow(0 0 3px var(--rc,#38bdf8))}
.halo{fill:none;stroke:var(--tone);stroke-width:1;opacity:.3;transition:stroke .3s ease}
.ping{fill:none;stroke:var(--tone);stroke-width:1.5;opacity:0;transform-box:fill-box;transform-origin:center}

/* sentinel eye: closed while paused, opens when the bot runs, pupil follows the cursor */
.lid{transform-box:fill-box;transform-origin:center;transform:scaleY(var(--open));transition:transform .45s ${SPRING_SOFT},translate .14s ease-out}
.blink{transform-box:fill-box;transform-origin:center}
.sclera{fill:rgba(255,255,255,.07);stroke:var(--tone);stroke-width:1.3;vector-effect:non-scaling-stroke;transition:stroke .3s ease}
.pgroup{transition:transform .14s ease-out}
.pupil{fill:var(--tone);transform-box:fill-box;transform-origin:center;transition:fill .3s ease,opacity .25s ease}
.hud[data-eye=sleep]{--open:.1}
.hud[data-eye=sleep] .pupil{opacity:0}
.hud[data-eye=focus]{--open:.6}

.status{flex:none;width:100%;min-width:0;display:flex;align-items:center;justify-content:center;gap:6px;text-align:center}
.txt{min-width:0;max-width:100%;display:flex;flex-direction:column;justify-content:center;align-items:center}
.stext{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font:800 11px ui-monospace,SFMono-Regular,Menlo,monospace;text-transform:uppercase;letter-spacing:.12em;color:var(--tone);transition:color .3s ease,text-shadow .3s ease}
.ssub{min-width:0;max-width:100%;margin-top:3px;white-space:normal;text-align:center;
  font:600 11px/1.3 Inter,-apple-system,system-ui,sans-serif;letter-spacing:.2px;color:#cbd5e1}
.min .ssub{display:none}
.hud.run .stext{text-shadow:0 0 8px color-mix(in srgb,var(--tone) 60%,transparent)}
.hx{display:none}
.min .hx{display:inline-block}
.hx.num{min-width:38px;text-align:right}
.tag{flex-shrink:0;font-size:10px;font-weight:800;padding:1px 5px;border-radius:4px;
  color:#4ade80;background:rgba(34,197,94,.2);border:1px solid rgba(34,197,94,.4)}
.chip:active,.reset:active{box-shadow:inset 0 2px 4px rgba(0,0,0,.45)}

/* orb: paused + collapsed = just the ring */
.hud.orb .status,.hud.orb .hx{display:none}
.hud.orb .trace{display:none}
.hud.orb[data-skin]{--r:999px}

/* body */
.body{width:248px;display:grid;grid-template-rows:1fr;padding:10px 12px;overflow:hidden;
  transition:grid-template-rows .32s cubic-bezier(.2,.8,.2,1),opacity .2s ease,padding .32s cubic-bezier(.2,.8,.2,1),visibility .32s}
.bin{min-height:0;overflow:hidden;display:flex;flex-direction:column;gap:10px}
.min .body{grid-template-rows:0fr;opacity:0;visibility:hidden;padding-top:0;padding-bottom:0}
.row{display:flex;align-items:stretch;gap:6px}
.chip{position:relative;overflow:hidden;display:flex;align-items:center;padding:0 9px;
  font-size:11px;font-weight:800;letter-spacing:.4px;white-space:nowrap;border-radius:8px;
  color:#cbd5e1;background:rgba(148,163,184,.15);border:1px solid rgba(148,163,184,.3);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.1),inset 0 -1px 0 rgba(0,0,0,.25)}
.chip.on{color:#4ade80;background:rgba(34,197,94,.2);border-color:rgba(34,197,94,.4)}
.chip:hover{filter:brightness(1.2)}
.ripple{position:absolute;border-radius:50%;background:rgba(255,255,255,.35);pointer-events:none}
.dg{display:inline-block}
/* settings panel: control-center tiles (height animates via grid rows, so it always matches the real content) */
.panel{display:grid;grid-template-rows:0fr;overflow:hidden;
  opacity:0;visibility:hidden;padding-top:0;margin-top:-10px;
  border-top:0 solid rgba(255,255,255,.08);
  transition:grid-template-rows .32s cubic-bezier(.2,.8,.2,1),opacity .2s ease,padding .32s cubic-bezier(.2,.8,.2,1),margin .32s cubic-bezier(.2,.8,.2,1),border-width .32s ease,visibility .32s}
.panel.open{grid-template-rows:1fr;opacity:1;visibility:visible;padding-top:10px;margin-top:0;border-top-width:1px}
.pin{min-height:0;overflow:hidden;display:flex;flex-direction:column;gap:8px}
.panel.open .pin>*{animation:aq-in .26s cubic-bezier(.2,.8,.2,1) backwards;animation-delay:calc(var(--i,0) * 24ms)}
@keyframes aq-in{from{opacity:0;transform:translateY(-4px)}}
.srow{display:flex;align-items:center;gap:8px;margin:0 -4px;padding:0 4px;border-radius:6px;transition:background-color .15s ease}
.srow:hover{background:rgba(255,255,255,.04)}
.srow:hover .slabel{color:#fff}
.slabel{flex-shrink:0;width:52px;font-size:10px;font-weight:800;letter-spacing:.5px;color:#cbd5e1}
.seg{position:relative;flex:1;display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:2px;padding:2px;
  background:rgba(0,0,0,.35);border:1px solid rgba(255,255,255,.08);border-radius:8px}
.seg button{position:relative;z-index:1;padding:5px 0;font-size:11px;font-weight:600;letter-spacing:.2px;color:#b6c2d3;border-radius:6px}
.seg button:hover{color:#fff}
.seg button.on{color:#fff;font-weight:800}
.thumb{position:absolute;top:2px;bottom:2px;left:0;width:0;border-radius:6px;pointer-events:none;
  background:color-mix(in srgb,var(--ac) 22%,transparent);
  box-shadow:0 1px 4px rgba(0,0,0,.4),inset 0 0 0 1px color-mix(in srgb,var(--ac) 50%,transparent);
  transition:transform .2s ease,width .2s ease,background-color .2s ease,box-shadow .2s ease}
.risky .thumb{background:rgba(245,158,11,.25);box-shadow:0 1px 4px rgba(0,0,0,.4),inset 0 0 0 1px rgba(245,158,11,.6)}
.acts{display:flex;gap:6px}
.reset{flex:1;padding:6px 0;font-size:11px;font-weight:800;letter-spacing:.5px;color:#cbd5e1;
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
.tip.show{opacity:1;visibility:visible;transform:none}
.tip::after{content:'';position:absolute;left:var(--ax,50%);width:8px;height:8px;background:#0b1220;border:1px solid rgba(255,255,255,.15);transform:translateX(-50%) rotate(45deg)}
.tip:not(.below)::after{bottom:-5px;border-top:0;border-left:0}
.tip.below::after{top:-5px;border-bottom:0;border-right:0}

/* skins: glass is the default look above */
.hud[data-skin=carbon]{background:repeating-linear-gradient(45deg,rgba(255,255,255,.035) 0 2px,transparent 2px 6px),#0b0d10;
  backdrop-filter:none;border-color:rgba(255,255,255,.14)}
.hud[data-skin=carbon] .chip,.hud[data-skin=carbon] .seg{border-radius:4px}
.hud[data-skin=neon]{background:rgba(8,10,14,.5);backdrop-filter:blur(10px);
  border-color:color-mix(in srgb,var(--tone) 70%,transparent);
  box-shadow:0 0 0 1px color-mix(in srgb,var(--tone) 35%,transparent),0 0 16px color-mix(in srgb,var(--tone) 40%,transparent),inset 0 0 14px color-mix(in srgb,var(--tone) 16%,transparent)}
.hud[data-skin=neon].drag{box-shadow:0 0 0 1px color-mix(in srgb,var(--tone) 35%,transparent),0 0 28px color-mix(in srgb,var(--tone) 55%,transparent),inset 0 0 14px color-mix(in srgb,var(--tone) 16%,transparent)}
/* liquid: near-clear glass, bright specular rim, inner refraction shading */
.hud[data-skin=liquid]{--ac:#7dd3fc;
  background:linear-gradient(135deg,rgba(255,255,255,.16),rgba(255,255,255,.03) 42%,rgba(255,255,255,.07)),rgba(40,52,72,.26);
  backdrop-filter:blur(20px) saturate(1.9) brightness(1.1);border-color:rgba(255,255,255,.3);
  box-shadow:inset 0 1px 1px rgba(255,255,255,.7),inset 0 -1px 1px rgba(255,255,255,.2),inset 1px 0 1px rgba(255,255,255,.28),inset -1px 0 1px rgba(255,255,255,.14),
    inset 0 14px 26px -14px rgba(255,255,255,.34),inset 0 -16px 24px -16px rgba(0,0,0,.4),0 2px 6px rgba(0,0,0,.25),var(--sx,0px) 14px 36px rgba(0,0,0,.4)}
.hud[data-skin=liquid]::after{content:'';position:absolute;inset:0;border-radius:inherit;pointer-events:none;mix-blend-mode:screen;opacity:.55;
  background:radial-gradient(130% 70% at 18% -12%,rgba(255,255,255,.4),transparent 55%)}
.hud[data-skin=liquid] .stext{font-weight:900;letter-spacing:.1em;text-shadow:0 1px 3px rgba(0,0,0,.55)}
.hud[data-skin=liquid] .ssub{color:#e2e8f0;text-shadow:0 1px 2px rgba(0,0,0,.5)}
.hud[data-skin=liquid] .tick{stroke:rgba(255,255,255,.3)}
.hud[data-skin=liquid] .chip{background:rgba(255,255,255,.12);border-color:rgba(255,255,255,.3);box-shadow:inset 0 1px 1px rgba(255,255,255,.5),inset 0 -1px 1px rgba(0,0,0,.18)}

.inner{width:100%}



/* round 4 */
.tick.wave{stroke:color-mix(in srgb,var(--tone) 50%,transparent)}
.hud:not([data-skin=liquid]){--ac:#38bdf8}
.hud[data-skin=carbon]{--ac:#fbbf24}
.hud[data-skin=neon]{--ac:var(--tone)}

/* round 5 */
.halo{transform-box:fill-box;transform-origin:center;transition:stroke .3s ease,opacity .3s ease,transform .3s ease,translate .14s ease-out}
.hud:hover .halo{opacity:.7;transform:scale(1.25)}
.hud[data-skin=carbon] .stext{font-weight:900;letter-spacing:.06em}
.hud[data-skin=neon] .stext{letter-spacing:.2em;text-shadow:0 0 8px color-mix(in srgb,var(--tone) 70%,transparent)}
.hud[data-skin=carbon] .tick{stroke-linecap:butt}
.hud[data-skin=neon] .tick{stroke-width:3.2}
.hud[data-skin=neon] .tick.lit{filter:drop-shadow(0 0 5px var(--rc,#38bdf8))}
.hud[data-skin=glass]:has(.panel.open){backdrop-filter:blur(20px) saturate(1.5)}
.hud[data-skin=neon]:has(.panel.open){backdrop-filter:blur(18px)}
.chip,.seg{border-radius:max(4px,calc(var(--r) - 4px))}
.reset,.thumb,.seg button{border-radius:max(3px,calc(var(--r) - 6px))}

/* round 6: orb float */
@keyframes aq-bob{50%{translate:0 -1.5px}}
.hud.orb{animation:aq-bob 3.4s ease-in-out infinite}
.hud.orb.drag{animation:none}

/* the eye is the whole HUD: tap it to start/stop, hold it for quick settings */
.hud.min:not([data-skin=carbon]){--r:30px}
.meta{display:contents}
.hud.min .meta{display:flex;align-items:center;justify-content:center;gap:6px}
.hud.orb .meta{display:none}
.hud.min .meta .hx{position:static;left:auto;top:auto;transform:none;min-width:0;padding:0;border:0;background:none;font-size:10px;letter-spacing:.14em;font-weight:800}
.hud.min .meta .tag:not([hidden])+.hx::before{content:'·';margin-right:6px;color:#94a3b8;opacity:.6}
.hud .sclera{stroke-width:2.2}
.hud:not(.min) .hx{display:inline-block;position:absolute;top:11px}
.hud .hx.tag{left:12px}
.hud .hx.num{left:50%;min-width:0;transform:translateX(-50%);text-align:center}
.hud .row{justify-content:center}
.hud .row .chip{padding:6px 14px}
.hud.orb .hdr{padding:8px}
.hud.orb{--r:999px}

/* collapsed core: shrink the eye so the idle HUD stays out of the way (hover/open size is unchanged) */
.hud.min .ring{width:40px;height:40px}
.hud.min .hdr{padding:8px 10px 10px;gap:2px}
.hud.min .stext{font-size:11px}

/* call to action: while paused and open, a soft ripple on the eye says 'tap me' */
.hud .ring::after{content:'';position:absolute;inset:6px;border-radius:50%;border:1.5px solid var(--tone);opacity:0;pointer-events:none}
.hud:not(.min):not(.run) .ring::after{animation:aq-cta 2s ease-out infinite}
@keyframes aq-cta{0%{transform:scale(.75);opacity:.7}100%{transform:scale(1.3);opacity:0}}

/* gyroscope: two thin rings precess inside the core while IN QUEUE (core only; replaces the orbit tick there) */
.gyro{display:none;position:absolute;inset:25%;perspective:140px;pointer-events:none}
.hud.inq .gyro{display:block}
.gyro i{position:absolute;inset:0;border:1px solid var(--tone);border-radius:50%;opacity:.5}
.gyro i:nth-child(1){animation:aq-g1 4s linear infinite}
.gyro i:nth-child(2){animation:aq-g2 5.5s linear infinite}
@keyframes aq-g1{from{transform:rotateZ(0deg) rotateY(72deg)}to{transform:rotateZ(360deg) rotateY(72deg)}}
@keyframes aq-g2{from{transform:rotateZ(60deg) rotateX(72deg)}to{transform:rotateZ(-300deg) rotateX(72deg)}}

/* open core HUD: the Auto-Ready chip already shows the state, so the AUTO tag is only for the collapsed pill */
.hud:not(.min) .hx.tag{display:none}

/* Auto-Ready chip: green when on, red when off (dot is filled/hollow so it isn't color-only) */
.chip::before{content:'';flex-shrink:0;width:6px;height:6px;margin-right:6px;border-radius:50%;background:currentColor}
.chip:not(.on)::before{background:transparent;box-shadow:inset 0 0 0 1.5px currentColor}
.chip:not(.on){color:#f87171;background:rgba(239,68,68,.18);border-color:rgba(239,68,68,.45)}
.chip.on{color:#4ade80;background:rgba(34,197,94,.2);border-color:rgba(34,197,94,.45)}
.hud[data-skin=liquid] .chip:not(.on){background:rgba(239,68,68,.22);border-color:rgba(248,113,113,.55)}
.hud[data-skin=liquid] .chip.on{background:rgba(34,197,94,.26);border-color:rgba(74,222,128,.6)}

/* ================= round 8 ================= */

/* eye expressions: every shape has the same path structure, so the browser morphs between them */
.sclera,#aqeye path{d:path('M8.5 14Q14 8.6 19.5 14Q14 19.4 8.5 14Z')}
.sclera{transition:stroke .3s ease,d .38s cubic-bezier(.34,1.4,.64,1)}
#aqeye path{transition:d .38s cubic-bezier(.34,1.4,.64,1)}
.hud[data-eye=angry] .sclera,.hud[data-eye=angry] #aqeye path{d:path('M8.5 12.4Q14 11.4 19.5 15.4Q14 19.6 8.5 12.4Z')}
.hud[data-eye=droop] .sclera,.hud[data-eye=droop] #aqeye path{d:path('M8.5 15.4Q14 11.2 19.5 15.4Q14 17.6 8.5 15.4Z')}
.hud[data-eye=happy] .sclera,.hud[data-eye=happy] #aqeye path{d:path('M8.5 15.6Q14 8.2 19.5 15.6Q14 12.4 8.5 15.6Z')}
.hud[data-eye=wide] .sclera,.hud[data-eye=wide] #aqeye path{d:path('M7.4 14Q14 6.2 20.6 14Q14 21.8 7.4 14Z')}
/* faces for the quiet states: reading squint (play hub), content smile (finished), scanning (veto / pick / vote), looking away (other tab) */
.hud[data-eye=read] .sclera,.hud[data-eye=read] #aqeye path{d:path('M8.5 14Q14 11.6 19.5 14Q14 16.4 8.5 14Z')}
.hud[data-eye=content] .sclera,.hud[data-eye=content] #aqeye path{d:path('M8.5 15Q14 10 19.5 15Q14 13.2 8.5 15Z')}
.hud[data-eye=scan] .sclera,.hud[data-eye=scan] #aqeye path{d:path('M8 14Q14 7.4 20 14Q14 20.6 8 14Z')}
.hud[data-eye=away]{--open:.75}
.hud[data-eye=away] .pgroup{transform:translate(2.3px,-.9px)!important}
.hud[data-eye=radar] .pupil{animation:aq-radar 2.6s ease-in-out infinite}
.hud[data-eye=scan] .pupil{animation:aq-radar 1.3s ease-in-out infinite}
@keyframes aq-radar{0%,100%{translate:-2.7px 0}50%{translate:2.7px 0}}
.hud.lite .pupil{animation:none!important}

/* radial quick settings around the eye (core layout): right-click or long-press the eye */
.rad{position:absolute;inset:0;pointer-events:none;z-index:3}
.rb{position:absolute;left:50%;top:50%;width:28px;height:28px;margin:-14px 0 0 -14px;display:flex;align-items:center;justify-content:center;
  border-radius:50%;color:#e2e8f0;background:rgba(15,23,42,.94);border:1px solid rgba(255,255,255,.24);
  box-shadow:0 3px 10px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.2);
  translate:0 0;scale:.3;opacity:0;visibility:hidden;pointer-events:none;
  transition:translate .4s ${SPRING},scale .4s ${SPRING},opacity .16s ease,visibility .4s,background-color .15s ease,border-color .15s ease,color .15s ease}
.rb svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.hud.rad-open .rb{translate:var(--x) var(--y);scale:1;opacity:1;visibility:visible;pointer-events:auto;transition-delay:calc(var(--i) * 22ms)}
.rb:hover{background:color-mix(in srgb,var(--ac) 30%,rgba(15,23,42,.96));border-color:var(--ac);color:var(--ac)}
.rb.on{color:#4ade80;border-color:rgba(74,222,128,.65);background:rgba(34,197,94,.26)}
.rb.off{color:#f87171;border-color:rgba(248,113,113,.6);background:rgba(239,68,68,.24)}
/* weapon wheel: while you hold and flick, the icon you are pointing at lights up and grows */
.hud .rb.aim{background:color-mix(in srgb,var(--ac) 30%,rgba(15,23,42,.96));border-color:var(--ac);color:var(--ac)}
.hud.rad-open .rb.aim{scale:1.2;transition-delay:0s}
.hud.rad-open .status,.hud.rad-open .hx{opacity:.12;pointer-events:none}
.status,.hx{transition:opacity .2s ease}

/* island morph: collapsed + active = a slim capsule (eye left, label and clock right) */
.hud.min:not(.orb) .hdr{display:grid;grid-template-columns:auto auto;grid-template-areas:"ring status" "ring meta";
  column-gap:9px;row-gap:2px;align-items:center;justify-content:start;justify-items:start;padding:7px 16px 7px 8px;gap:2px 9px}
.hud.min:not(.orb) .ring{grid-area:ring;width:36px;height:36px}
.hud.min:not(.orb) .status{grid-area:status;width:auto;justify-content:flex-start;text-align:left}
.hud.min:not(.orb) .txt{align-items:flex-start}
.hud.min:not(.orb) .meta{grid-area:meta;display:flex;justify-content:flex-start}
.hud.min:not(.orb) .stext{font-size:11px}
.meta,.meta .hx,.stext{white-space:nowrap}
.wv{display:none;align-items:center;gap:2px;height:11px}
.wv i{width:2px;height:100%;border-radius:1px;background:var(--tone);transform:scaleY(.25);animation:aq-wv 1s ease-in-out infinite}
.wv i:nth-child(2){animation-delay:-.2s}.wv i:nth-child(3){animation-delay:-.55s}.wv i:nth-child(4){animation-delay:-.8s}
@keyframes aq-wv{50%{transform:scaleY(1)}}
.hud.min.inq .wv{display:flex}
.hud.lite .wv i{animation:none;transform:scaleY(.6)}

/* smooth sideways glide when the HUD dodges a site panel or snaps to a corner */
.hud.glide{transition:${BASE_TRANSITION},left .45s ${GLIDE},right .45s ${GLIDE}}

/* ambient light: the eye's colour bleeds onto the page edge beside the HUD */
.amb{position:fixed;bottom:0;width:640px;height:520px;max-width:100vw;max-height:100vh;pointer-events:none;z-index:9999998;opacity:0;
  background:radial-gradient(ellipse 100% 100% at var(--ax,100%) 100%,color-mix(in srgb,var(--tone,#ef4444) 60%,transparent),transparent 68%);
  transition:opacity .7s ease}
.amb.left{left:0;--ax:0%}
.amb.right{right:0;--ax:100%}
.amb.on{opacity:var(--ao,.3)}
@keyframes aq-amb{50%{opacity:calc(var(--ao,.3) * .5)}}
.amb.breathe{animation:aq-amb 4.2s ease-in-out infinite}

/* skin: hologram (no blur at all, so it stays cheap): scanlines, cyan edge, chromatic text split */
.hud[data-skin=holo]{--r:10px;--ac:#22d3ee;
  background:repeating-linear-gradient(0deg,rgba(103,232,249,.05) 0 1px,transparent 1px 3px),linear-gradient(160deg,rgba(8,47,73,.84),rgba(7,15,30,.95));
  backdrop-filter:none;border-color:rgba(34,211,238,.6);
  box-shadow:inset 0 0 18px rgba(34,211,238,.14),0 0 0 1px rgba(34,211,238,.16),0 0 18px rgba(34,211,238,.26),0 10px 28px rgba(0,0,0,.55)}
.hud[data-skin=holo]::after{content:'';position:absolute;left:0;right:0;top:0;height:42%;pointer-events:none;
  background:linear-gradient(180deg,transparent,rgba(103,232,249,.13),transparent);animation:aq-scan 3.8s linear infinite}
@keyframes aq-scan{from{transform:translateY(-110%)}to{transform:translateY(260%)}}
.hud[data-skin=holo] .stext{letter-spacing:.14em;text-shadow:-1px 0 rgba(255,60,120,.6),1px 0 rgba(34,230,255,.6)}
.hud[data-skin=holo] .tick{stroke:rgba(103,232,249,.3)}
.hud[data-skin=holo].min:not(.orb){--r:14px}

/* skin row: label on top so five options fit */
.srow.stack{flex-wrap:wrap;row-gap:3px}
.srow.stack .slabel{width:100%}
.srow.stack .seg{flex:1 1 100%}

/* Lite effects: no blur, grain, gyro, spinning border or heartbeat; much lighter on slower GPUs */
.hud.lite{backdrop-filter:none!important;background:rgba(13,17,23,.97)!important}
.hud.lite[data-skin=liquid]{background:rgba(30,40,58,.97)!important}
.hud.lite[data-skin=neon]{background:rgba(8,10,14,.96)!important}
.hud.lite[data-skin=carbon]{background:#0b0d10!important}
.hud.lite[data-skin=holo]{background:rgba(7,18,32,.97)!important}
.hud.lite[data-skin=liquid]::after,.hud.lite[data-skin=holo]::after,.hud.lite .gyro,.hud.lite .edge,.hud.lite .trace{display:none!important}
.hud.lite.orb{animation:none!important}

/* hold-to-open arc around the eye */
.holdarc{fill:none;stroke:var(--tone);stroke-width:1.4;stroke-linecap:round;stroke-dasharray:100;stroke-dashoffset:100;opacity:0;pointer-events:none}

/* radial value labels */
.rl{position:absolute;top:100%;left:50%;transform:translateX(-50%);margin-top:3px;font:800 10px/1 Inter,-apple-system,system-ui,sans-serif;letter-spacing:.2px;white-space:nowrap;color:#e2e8f0;text-shadow:0 1px 3px rgba(0,0,0,.85);pointer-events:none}

/* settings sections: BOT heading + collapsible LOOK */
.shead{display:flex;align-items:center;justify-content:space-between;width:100%;padding:0 2px;font-size:10px;font-weight:800;letter-spacing:.14em;color:#94a3b8;text-align:left}
button.shead:hover{color:#fff}
.chev{display:inline-block;font-size:14px;line-height:1;transition:transform .25s ease}
.shead.open .chev{transform:rotate(90deg)}
.fold{display:grid;grid-template-rows:0fr;visibility:hidden;margin-top:-8px;
  transition:grid-template-rows .3s cubic-bezier(.2,.8,.2,1),visibility .3s,margin .3s cubic-bezier(.2,.8,.2,1)}
.fold.open{grid-template-rows:1fr;visibility:visible;margin-top:0}
.fin{min-height:0;overflow:hidden;display:flex;flex-direction:column;gap:8px}
.srow.stack .seg button{font-size:10px;letter-spacing:0}

/* skin: flat (minimal): solid, no glow, no grain, no blur */
.hud[data-skin=minimal]{--r:14px;--ac:#94a3b8;background:#0f1319;backdrop-filter:none;border-color:rgba(255,255,255,.12);
  box-shadow:0 6px 18px rgba(0,0,0,.5)}
.hud[data-skin=minimal].min:not(.orb){--r:14px}
.hud[data-skin=minimal] .stext{font-weight:700;letter-spacing:.08em;text-shadow:none}
.hud[data-skin=minimal] .tick{stroke:rgba(255,255,255,.2)}
.hud[data-skin=minimal].drag{box-shadow:0 10px 26px rgba(0,0,0,.6)}
.hud.lite[data-skin=minimal]{background:#0f1319!important}

/* sleeping orb: little z's drift up off the eye while the bot is paused */
.zzz{display:none;position:absolute;right:14px;top:12px;z-index:2;pointer-events:none;font:800 9px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--tone)}
.hud.orb .zzz{display:block}
.zzz i{position:absolute;left:0;top:0;font-style:normal;opacity:0;animation:aq-z 3.6s ease-in infinite}
.zzz i:nth-child(2){animation-delay:1.2s}
.zzz i:nth-child(3){animation-delay:2.4s}
@keyframes aq-z{0%{opacity:0;transform:translate(0,6px) scale(.6)}25%{opacity:.85}100%{opacity:0;transform:translate(6px,-10px) scale(1.1)}}
.hud.lite .zzz{display:none!important}

/* native squircle corners (Chromium 139+) on the small controls; the big glass panel stays a plain rounded rect (faster to paint) */
@supports (corner-shape:squircle){
  .chip,.reset,.seg{corner-shape:squircle}
}

@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}.edge{display:none}}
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
      if (settings.hudSide !== 'left' && settings.hudSide !== 'right') settings.hudSide = DEFAULTS.hudSide;
      if (!SKINS.includes(settings.skin)) settings.skin = DEFAULTS.skin;
      if (settings.effects !== 'lite') settings.effects = 'full';
      settings.ambient = settings.ambient !== false;
      settings.score = settings.score !== false;
      if (!Number.isFinite(settings.hintsShown)) settings.hintsShown = 0;
      isAutoReadyEnabled = settings.autoReady;
      clickIntervalMs = settings.delay;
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

// Neon runs brighter, carbon runs muted, liquid runs a touch lighter
function skinTone(c) {
  if (!/^#[0-9a-f]{6}$/i.test(c)) return c;
  if (settings.skin === 'neon') return mixHex(c, '#ffffff', 0.22);
  if (settings.skin === 'liquid') return mixHex(c, '#ffffff', 0.12);
  if (settings.skin === 'holo') return mixHex(c, '#67e8f9', 0.16);
  if (settings.skin === 'carbon') return mixHex(c, '#8a8a8a', 0.25);
  return c;
}

// One color drives the accent bar, dot and status text
function currentTone() {
  if (!isBotEnabled || slowReady) return skinTone('#ef4444');
  if (currentStatus.text === 'STANDBY') return skinTone('#22c55e');
  return skinTone(currentStatus.color);
}

function toggleBot() {
  isBotEnabled = !isBotEnabled;
  pauseReason = null;
  saveSettings({ enabled: isBotEnabled });
  if (isBotEnabled) claimOwner(); // the tab you press Start in is the one that clicks Play
  if (!isBotEnabled) joinDeadline = null;
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(isBotEnabled ? 'STANDBY' : 'PAUSED', isBotEnabled ? '#94a3b8' : '#ef4444');
}

function pauseBot(reasonText) {
  isBotEnabled = false;
  saveSettings({ enabled: false });
  pauseReason = true;
  joinDeadline = null;
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(reasonText || 'PAUSED', '#ef4444');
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
  const amb = h('div', 'amb');
  root.append(h('style', '', { textContent: HUD_CSS }), amb, hud, tipEl);

  // --- Positioning ---
  let snapTimer = null;
  let isDragging = false;
  let lift = 0; // px the HUD is nudged up to clear site UI
  let panelL = 0, panelR = 0; // width of a big site panel on the left / right edge (the HUD slides out of its way)
  let panelElL = null, panelElR = null; // the panel elements themselves, so their edge can be followed every frame
  let following = false, trackRaf = 0, trackUntil = 0, scanTick = 0, rawL = 0, rawR = 0, trackStart = 0;

  const setTone = (t) => { hud.style.setProperty('--tone', t); amb.style.setProperty('--tone', t); };

  function applyAnchor(side) {
    hud.classList.toggle('glide', !isDragging && !following);
    css(hud, {
      top: 'auto',
      bottom: `${DOCK_PAD.bottom + lift}px`,
      left: side === 'left' ? `${Math.max(DOCK_PAD.left, panelL + 14)}px` : 'auto',
      right: side === 'right' ? `${edgeR(panelR)}px` : 'auto',
      transformOrigin: `bottom ${side}`
    });
    hud.style.setProperty('--sx', side === 'left' ? '8px' : '-8px');
    syncAmbient();
  }

  // Ambient light: the eye's colour bleeds onto the page edge beside the HUD (opacity only, so it is cheap)
  function syncAmbient() {
    const t = currentStatus.text;
    let level = 0;
    if (settings.ambient) {
      if (!isBotEnabled) level = pauseReason ? 0.42 : 0;
      else if (/STANDBY/.test(t)) level = 0.16;
      else if (/JOINING/.test(t)) level = 0.26;
      else if (t === 'IN QUEUE') level = 0.3;
      else if (/READY UP \(MANUAL\)/.test(t)) level = 0.6;
      else level = 0.26;
    }
    const side = settings.hudSide;
    amb.classList.toggle('left', side === 'left');
    amb.classList.toggle('right', side !== 'left');
    amb.style.setProperty('--ao', String(level));
    amb.classList.toggle('on', level > 0);
    amb.classList.toggle('breathe', level > 0 && isBotEnabled && !reduceMotion && settings.effects !== 'lite' && /IN QUEUE|READY UP/.test(t));
  }

  function applySkin() {
    hud.dataset.skin = settings.skin;
    setTone(currentTone());
    fitWidth();
  }

  function applyEffects() {
    hud.classList.toggle('lite', settings.effects === 'lite');
    syncPulse();
    syncTrace();
  }

  function applySize() {
    hud.style.transform = `scale(${SIZE_SCALE[settings.size] || 1})`;
  }

  function clampPosition(left, top) {
    const pad = 12;
    const r = hud.getBoundingClientRect();
    const maxLeft = Math.max(pad, window.innerWidth - r.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - r.height - pad);
    const safeLeft = Math.round(Math.min(Math.max(pad, left), maxLeft));
    const safeTop = Math.round(Math.min(Math.max(pad, top), maxTop));
    const ox = left - safeLeft, oy = top - safeTop;
    const over = Math.abs(ox) > 1 || Math.abs(oy) > 1;
    css(hud, {
      left: `${safeLeft}px`, top: `${safeTop}px`, bottom: 'auto', right: 'auto',
      transformOrigin: `${ox > 1 ? 'right' : 'left'} ${oy > 1 ? 'bottom' : 'top'}`,
      scale: over ? `${1 - Math.min(Math.abs(ox), 80) / 400} ${1 - Math.min(Math.abs(oy), 80) / 400}` : ''
    });
  }

  function resetToDefault() {
    clearTimeout(snapTimer);
    saveSettings({ hudSide: DEFAULTS.hudSide });
    applyAnchor(DEFAULTS.hudSide);
  }

  function snapToCorner(flick) {
    const rect = hud.getBoundingClientRect();
    const k = SIZE_SCALE[settings.size] || 1;
    const cw = document.documentElement.clientWidth, ch = document.documentElement.clientHeight; // what fixed left/right/bottom are measured from (excludes the scrollbar)
    const side = flick || (rect.left + rect.width / 2 < window.innerWidth / 2 ? 'left' : 'right');
    const targetLeft = side === 'left' ? Math.max(DOCK_PAD.left, panelL + 14) : cw - hud.offsetWidth * k - edgeR(panelR);
    const targetTop = ch - hud.offsetHeight * k - (DOCK_PAD.bottom + lift);

    hud.style.transition = `${BASE_TRANSITION}, rotate 0.25s ease-out, left 0.42s ${GLIDE}, top 0.42s ${GLIDE}`;
    css(hud, { left: `${targetLeft}px`, top: `${targetTop}px`, right: 'auto', bottom: 'auto' });
    saveSettings({ hudSide: side });

    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => {
      hud.style.transition = '';
      if (!isDragging) applyAnchor(settings.hudSide); // same spot, just switches back to corner anchoring
    }, 440);
  }

  // --- Island: the HUD opens on hover / proximity and folds back to the pill when you leave ---
  let hovering = false;
  let near = false; // cursor within 30px of the HUD

  hud.addEventListener('mouseenter', () => { hovering = true; islandSync(); });
  hud.addEventListener('mouseleave', () => {
    hovering = false;
    islandSync();
    setTimeout(() => { if (!hovering) closeRadial(); }, 1200); // the quick-settings ring folds away once you leave
  });
  hud.addEventListener('focusin', () => islandSync());
  hud.addEventListener('focusout', () => setTimeout(islandSync));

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
    if (!t || isDragging) return;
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

  function addRipple(btn) {
    btn.addEventListener('pointerdown', (e) => {
      if (reduceMotion) return;
      const r = btn.getBoundingClientRect();
      const k = r.width / btn.offsetWidth || 1;
      const d = Math.max(btn.offsetWidth, btn.offsetHeight) * 2;
      const el = h('span', 'ripple');
      css(el, {
        width: `${d}px`,
        height: `${d}px`,
        left: `${(e.clientX - r.left) / k - d / 2}px`,
        top: `${(e.clientY - r.top) / k - d / 2}px`
      });
      btn.appendChild(el);
      el.animate(
        [{ transform: 'scale(0)', opacity: 0.6 }, { transform: 'scale(1)', opacity: 0 }],
        { duration: 450, easing: 'ease-out' }
      ).onfinish = () => el.remove();
    });
  }

  function setRoll(el, text) {
    if (el._t === text) return;
    const prev = el._t;
    el._t = text;
    const rebuild = !prev || prev.length !== text.length;
    if (rebuild) el.replaceChildren(...[...text].map((c) => h('span', 'dg', { textContent: c })));
    if (!prev || reduceMotion) return;
    [...text].forEach((c, i) => {
      if (!rebuild && c === prev[i]) return;
      const d = el.children[i];
      if (!rebuild) d.textContent = c;
      d.animate([{ transform: 'translateY(70%)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 200, delay: rebuild ? i * 25 : 0, easing: 'ease-out', fill: 'backwards' });
    });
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
  const header = h('div', 'hdr', { tip: 'Drag to move, double-click to reset position' });

  const ring = h('span', 'ring', { tip: 'Tap: start / stop (Alt+Q) · Hold, flick, release: quick settings · Middle-click: Auto-Ready' });
  let longPressed = false, pressTimer = null, pressAt = null, radialOpen = false, radBtns = null;
  let wheelHeld = false; // true from the moment a hold opens the quick-settings ring until you let go (weapon wheel)
  let holdAnim = null, arcAnim = null;
  const cancelPress = () => {
    clearTimeout(pressTimer);
    pressAt = null;
    if (holdAnim) { holdAnim.cancel(); holdAnim = null; }
    if (arcAnim) { arcAnim.cancel(); arcAnim = null; }
  };
  ring.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || collapsed() || e.target.closest('.rb')) return;
    pressAt = { x: e.clientX, y: e.clientY };
    if (!reduceMotion) holdAnim = ring.animate([{ scale: 1 }, { scale: 0.88 }], { duration: 480, easing: 'ease-out', fill: 'forwards' }); // the eye presses in while you hold
    if (!reduceMotion && holdArc) arcAnim = holdArc.animate([{ strokeDashoffset: 100, opacity: 1 }, { strokeDashoffset: 0, opacity: 1 }], { duration: 480, easing: 'linear', fill: 'forwards' }); // a thin arc fills around the eye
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
    if (e.target.closest('.rb')) return;               // radial buttons handle themselves
    if (performance.now() - dragEndAt < 250) return;   // that click was the end of a drag
    if (longPressed) { longPressed = false; return; }  // the click that ends a long-press
    if (e.detail === 3) { eyeRoll(); return; }         // triple-click: the eye rolls (the first two clicks cancel each other out)
    if (radialOpen) { closeRadial(); return; }
    toggleBot();
  });
  const tickMarks = Array.from({ length: TICKS }, (_, i) => `<line class="tick" x1="14" y1="1.5" x2="14" y2="4.5" transform="rotate(${i * (360 / TICKS)} 14 14)"/>`).join('');
  const EYE = 'M8.5 14Q14 8.6 19.5 14Q14 19.4 8.5 14Z';
  ring.innerHTML = `<svg viewBox="0 0 28 28" aria-hidden="true">${tickMarks}<clipPath id="aqeye"><path d="${EYE}"/></clipPath><circle class="halo" cx="14" cy="14" r="6.5"/><circle class="holdarc" cx="14" cy="14" r="8.4" pathLength="100" transform="rotate(-90 14 14)"/><circle class="ping" cx="14" cy="14" r="4"/><g class="lid"><g class="blink"><path class="sclera" d="${EYE}"/><g clip-path="url(#aqeye)"><g class="pgroup"><circle class="pupil" cx="14" cy="14" r="2.7"/></g></g></g></g></svg>`;
  const gyro = h('span', 'gyro');
  gyro.innerHTML = '<i></i><i></i>';
  ring.append(gyro);
  const rad = h('div', 'rad');
  ring.append(rad);
  const ticks = [...ring.querySelectorAll('.tick')];
  const pulseDot = ring.querySelector('.pupil');
  const pupilGroup = ring.querySelector('.pgroup');
  const blinkEl = ring.querySelector('.blink');
  const ringPing = ring.querySelector('.ping');
  const holdArc = ring.querySelector('.holdarc');
  const lidEl = ring.querySelector('.lid');
  const haloEl = ring.querySelector('.halo');

  const statusWrap = h('div', 'status');
  const statusIcon = makeStatusIcon(12);
  const txt = h('div', 'txt');
  const statusText = h('span', 'stext');
  const statusSub = h('span', 'ssub');
  txt.append(statusText, statusSub);
  statusWrap.append(statusIcon.el, txt);

  // Right-click the collapsed pill (or orb) to start/stop
  header.addEventListener('contextmenu', (e) => {
    if (collapsed()) { e.preventDefault(); toggleBot(); return; }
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
  const wv = h('span', 'wv');
  wv.innerHTML = '<i></i><i></i><i></i><i></i>';
  meta.append(arTag, hdrTimer, wv);
  header.append(ring, statusWrap, meta);

  // --- Sentinel eye: pupil follows the cursor (with a little depth), blinks now and then ---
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

  // The longer you sit IN QUEUE, the more the lid droops (down to about half open over 10 minutes); a match snaps it wide awake
  let queueSince = 0, lastOpen = '';
  function syncDroop() {
    let v = '';
    if (isBotEnabled && currentStatus.text === 'IN QUEUE') {
      if (!queueSince) queueSince = Date.now();
      v = Math.max(0.55, 1 - ((Date.now() - queueSince) / 600000) * 0.45).toFixed(2);
    } else {
      queueSince = 0;
    }
    if (v === lastOpen) return;
    lastOpen = v;
    if (v) hud.style.setProperty('--open', v); else hud.style.removeProperty('--open');
  }

  // Pupil swells with a flash of white when Ready Up shows / is clicked
  function dilate() {
    if (reduceMotion) return;
    pulseDot.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.8)', fill: '#fff', offset: 0.3 }, { transform: 'scale(1)' }],
      { duration: 520, easing: 'ease-out', composite: 'add' }
    );
  }

  // Easter egg: triple-click the eye and the pupil rolls a full circle
  function eyeRoll() {
    if (reduceMotion) return;
    pupilGroup.animate(
      Array.from({ length: 9 }, (_, i) => {
        const a = (i / 8) * 2 * Math.PI;
        return { transform: `translate(${(Math.cos(a) * 3).toFixed(2)}px, ${(Math.sin(a) * 1.4).toFixed(2)}px)` };
      }),
      { duration: 800, easing: 'ease-in-out' }
    );
  }

  let blinkTimer = null;
  function scheduleBlink() {
    blinkTimer = setTimeout(() => {
      if (isBotEnabled && !reduceMotion && !document.hidden) {
        blinkEl.animate([{ transform: 'scaleY(1)' }, { transform: 'scaleY(.08)', offset: 0.45 }, { transform: 'scaleY(1)' }], { duration: 170, easing: 'ease-in-out' });
      }
      scheduleBlink();
    }, 2500 + Math.random() * 3500);
  }
  scheduleBlink();
  signal.addEventListener('abort', () => clearTimeout(blinkTimer));

  // --- Dragging (starts after a 4px dead-zone so clicks never nudge the HUD) ---
  let moved = false;
  let dragEndAt = 0;
  let offsetX = 0, offsetY = 0;
  let vx = 0, lastMoveAt = 0, tiltTimer = null;
  let pending = null;

  header.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    pending = { x: e.clientX, y: e.clientY };
  });

  function beginDrag(p) {
    clearTimeout(snapTimer);
    isDragging = true;
    moved = false;
    hud.classList.add('drag');
    hud.classList.remove('glide');
    vx = 0;
    lastMoveAt = 0;
    islandSync();
    header.style.cursor = 'grabbing';
    const rect = hud.getBoundingClientRect();
    offsetX = p.x - rect.left;
    offsetY = p.y - rect.top;
    css(hud, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      right: 'auto',
      bottom: 'auto',
      transformOrigin: 'top left'
    });
  }

  window.addEventListener('mousemove', (e) => {
    if (pending) {
      if (wheelHeld) { pending = null; return; } // flicking the weapon wheel, not dragging the HUD
      if (Math.hypot(e.clientX - pending.x, e.clientY - pending.y) < 4) return;
      beginDrag(pending);
      pending = null;
    }
    if (!isDragging) return;
    moved = true;
    vx = vx * 0.6 + e.movementX * 0.4;
    lastMoveAt = e.timeStamp;
    hud.style.rotate = `${Math.max(-5, Math.min(5, vx * 0.5))}deg`;
    clearTimeout(tiltTimer);
    tiltTimer = setTimeout(() => { hud.style.rotate = ''; }, 90);
    clampPosition(e.clientX - offsetX, e.clientY - offsetY);
  }, { signal });

  window.addEventListener('mouseup', () => {
    pending = null;
    if (!isDragging) return;
    isDragging = false;
    hud.classList.remove('drag');
    islandSync();
    hud.style.rotate = '';
    hud.style.scale = '';
    clearTimeout(tiltTimer);
    header.style.cursor = '';
    if (moved) dragEndAt = performance.now(); // swallow the click that follows a drag
    const flicked = performance.now() - lastMoveAt < 80 && Math.abs(vx) > 6;
    if (moved) snapToCorner(flicked ? (vx > 0 ? 'right' : 'left') : null);
    else applyAnchor(settings.hudSide);
  }, { signal });

  header.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return;
    resetToDefault();
  });

  let nearAt = 0;
  window.addEventListener('mousemove', (e) => {
    if (isDragging || e.timeStamp - nearAt < 60) return;
    nearAt = e.timeStamp;
    const r = hud.getBoundingClientRect();
    const n = e.clientX > r.left - 30 && e.clientX < r.right + 30 && e.clientY > r.top - 30 && e.clientY < r.bottom + 30;
    if (n !== near) { near = n; islandSync(); }
  }, { signal });

  // --- Hotkey: Alt+Q ---
  function hotkey(e) {
    if (e.repeat) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyQ') {
      e.preventDefault();
      toggleBot();
    }
  }
  window.addEventListener('keydown', hotkey, { signal });

  // --- Body ---
  const body = h('div', 'body');
  const bin = h('div', 'bin');
  body.appendChild(bin);
  let settingsOpen = false;

  const panel = h('div', 'panel');
  const pin = h('div', 'pin');
  panel.appendChild(pin);
  let closingAnims = [];
  function paintSettings() {
    closingAnims.forEach((a) => a.cancel());
    closingAnims = [];
    if (!settingsOpen && panel.classList.contains('open') && !reduceMotion) {
      const kids = [...pin.children];
      closingAnims = kids.map((el, i) => {
        const a = el.animate(
          [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-4px)' }],
          { duration: 130, delay: (kids.length - 1 - i) * 14, easing: 'ease-in', fill: 'both' }
        );
        a.onfinish = () => a.cancel();
        return a;
      });
    }
    panel.classList.toggle('open', settingsOpen);
    islandSync();
  }

  function closeSettings() {
    settingsOpen = false;
    paintSettings();
  }

  window.addEventListener('mousedown', (e) => {
    if (settingsOpen && !e.composedPath().includes(hud)) closeSettings();
  }, { signal });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && settingsOpen) closeSettings();
  }, { signal });

  // First few times the HUD opens, point out that holding the eye opens quick settings
  let hintTimer = null;
  function maybeHint() {
    if (settings.hintsShown >= 3 || needsAttention()) return;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => {
      if (collapsed() || radialOpen || isDragging || tipTarget) return;
      saveSettings({ hintsShown: settings.hintsShown + 1 });
      flashTip(ring, 'Hold the eye, flick to an icon', 3400);
    }, 700);
  }

  let wasCollapsed = null;
  function unfold() {
    [...bin.children].forEach((el, i) => el.animate(
      [{ opacity: 0, transform: 'translateY(-8px) scale(.96)' }, { opacity: 1, transform: 'none' }],
      { duration: 380, delay: i * 55, easing: SPRING, fill: 'backwards' }
    ));
  }

  function applyMinimized(instant) {
    const c = collapsed();
    if (wasCollapsed === true && !c) { if (!reduceMotion) { unfold(); inhale(); } maybeHint(); }
    wasCollapsed = c;
    if (c && settingsOpen) closeSettings();
    if (c) closeRadial();
    hud.classList.toggle('min', c);
    syncOrb();
    header.dataset.tip = c
      ? 'Hover to open · right-click: start/stop · middle-click: Auto-Ready'
      : 'Drag to move · double-click to reset position';
    fitWidth(instant);
  }

  let islandTimer = null;
  function needsAttention() {
    return (!isBotEnabled && !!pauseReason && Date.now() - pauseAt < 5000) || currentStatus.text === 'READY UP (MANUAL)';
  }
  function islandSync() {
    clearTimeout(islandTimer);
    const hold = hovering || near || isDragging || settingsOpen || radialOpen || needsAttention() || hud.matches(':has(:focus-visible)');
    if (hold === islandAwake) return;
    islandTimer = setTimeout(() => { islandAwake = hold; applyMinimized(); }, hold ? 90 : 1500);
  }

  const row = h('div', 'row');

  const readyChip = h('button', 'chip', { textContent: 'AUTO-READY' });
  readyChip.setAttribute('role', 'switch');
  function toggleAutoReady(flash) {
    isAutoReadyEnabled = !isAutoReadyEnabled;
    saveSettings({ autoReady: isAutoReadyEnabled });
    if (!reduceMotion) blinkEl.animate([{ transform: 'scaleY(1)' }, { transform: 'scaleY(.06)', offset: 0.4 }, { transform: 'scaleY(1)' }], { duration: 380, easing: 'ease-in-out' }); // wink
    renderReadyState();
    refreshRadial();
    if (flash) flashTip(ring, `Auto-Ready ${isAutoReadyEnabled ? 'ON' : 'OFF'}`);
  }
  readyChip.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleAutoReady(false);
  });

  row.append(readyChip);
  addRipple(readyChip);

  let pulseAnim = null;
  let panic = false;
  const TEMPO = { 'STANDBY': 0.6, 'JOINING QUEUE...': 1.6, 'IN QUEUE': 1, 'WAITING ON PLAYERS': 0.8, 'READY UP (MANUAL)': 1.4 };
  const rate = () => panic ? 2.4 : TEMPO[currentStatus.text] ?? (/MATCH|VETO|PICKING|SERVER/.test(currentStatus.text) ? 0.7 : 1);
  function setPanic(on) {
    if (on === panic) return;
    panic = on;
    if (pulseAnim) pulseAnim.playbackRate = rate();
  }
  function syncPulse() {
    if (isBotEnabled && !reduceMotion && settings.effects !== 'lite') {
      if (!pulseAnim) {
        pulseAnim = pulseDot.animate(
          [
            { transform: 'scale(1)', opacity: 1 },
            { transform: 'scale(1.25)', opacity: 0.7 },
            { transform: 'scale(1)', opacity: 1 }
          ],
          { duration: 1600, iterations: Infinity, easing: 'ease-in-out' }
        );
        pulseAnim.playbackRate = rate();
      }
    } else if (pulseAnim) {
      pulseAnim.cancel();
      pulseAnim = null;
    }
  }

  // Heartbeat trace: beats while the bot runs, flat when paused
  const trace = h('canvas', 'trace');
  trace.width = 248;
  trace.height = 10;
  const tctx = trace.getContext('2d');
  const BEAT = [0, 0.15, 0, -0.15, 0.8, -0.35, 0, 0.2, 0.1, 0];
  const samples = new Array(124).fill(0);
  let queue = [];
  let nextBeat = 0;
  let lastStep = 0;
  let traceRaf = 0;

  function drawTrace() {
    tctx.clearRect(0, 0, trace.width, trace.height);
    tctx.beginPath();
    samples.forEach((v, i) => {
      const y = 7 - v * 4.5;
      if (i) tctx.lineTo(i * 2, y); else tctx.moveTo(0, y);
    });
    tctx.strokeStyle = currentTone();
    tctx.lineJoin = 'round';
    tctx.globalAlpha = 0.25;
    tctx.lineWidth = 3.2;
    tctx.stroke();
    tctx.globalAlpha = 1;
    tctx.lineWidth = 1.2;
    tctx.stroke();
  }

  function traceStep(t) {
    traceRaf = requestAnimationFrame(traceStep);
    if (t - lastStep < 45) return;
    lastStep = t;
    if (!queue.length && t >= nextBeat) { queue = [...BEAT]; nextBeat = t + 1400 / rate(); }
    samples.shift();
    samples.push(queue.length ? queue.shift() : 0);
    drawTrace();
  }

  function flatStep(t) {
    if (t - lastStep < 45) { traceRaf = requestAnimationFrame(flatStep); return; }
    lastStep = t;
    for (let i = 0; i < 3; i++) { samples.shift(); samples.push(queue.length ? queue.shift() : 0); }
    drawTrace();
    traceRaf = queue.length || samples.some(Boolean) ? requestAnimationFrame(flatStep) : 0;
  }

  function syncTrace() {
    cancelAnimationFrame(traceRaf);
    traceRaf = 0;
    if (isBotEnabled && !reduceMotion && settings.effects !== 'lite') {
      traceRaf = requestAnimationFrame(traceStep);
    } else if (!reduceMotion && samples.some(Boolean)) {
      queue = [0.9, 0.3, -0.7, -0.3, 0, 0, 0, 0];
      traceRaf = requestAnimationFrame(flatStep);
    } else {
      samples.fill(0);
      queue = [];
      drawTrace();
    }
  }

  function blip() {
    if (traceRaf) queue = BEAT.map((v) => v * 1.3);
  }

  function shake() {
    if (reduceMotion) return;
    hud.animate([{ translate: '0px' }, { translate: '-6px' }, { translate: '5px' }, { translate: '-3px' }, { translate: '2px' }, { translate: '0px' }], { duration: 380, easing: 'ease-out' });
  }

  // A round was scored: one gold pass of light around the ring plus a ping from the eye
  function scored() {
    sweep('#facc15');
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

  // STANDBY: a dim wave rolls around the ring every few seconds
  let wave = null;
  let waveI = 0;
  signal.addEventListener('abort', () => clearInterval(wave));
  function syncOrbit() {
    const idle = currentStatus.text === 'STANDBY' && isBotEnabled && !reduceMotion;
    if (idle && !wave) {
      wave = setInterval(() => {
        ticks.forEach((t) => t.classList.remove('wave'));
        const i = waveI++ % 40;
        if (i < TICKS) { ticks[i].classList.add('wave'); if (i) ticks[i - 1].classList.add('wave'); }
      }, 120);
    } else if (!idle && wave) {
      clearInterval(wave);
      wave = null;
      ticks.forEach((t) => t.classList.remove('wave'));
    }
  }

  // Plain-English second line under the status
  function renderSub() {
    let s = SUBS[currentStatus.text];
    if (typeof s === 'function') s = s();
    statusSub.textContent = s || 'Match in progress';
  }

  // The eye's face for the current state
  function eyeState() {
    const t = currentStatus.text;
    if (!isBotEnabled) return /BANNED/.test(t) ? 'angry' : /LEFT QUEUE|JOIN TIMEOUT/.test(t) ? 'droop' : 'sleep';
    if (/JOINING/.test(t)) return 'focus';
    if (t === 'IN QUEUE') return 'radar';
    if (/READY UP/.test(t)) return 'wide';
    if (/READIED/.test(t)) return 'happy';
    if (t === 'PLAY HUB') return 'read';
    if (t === 'ACTIVE ELSEWHERE') return 'away';
    if (/VETO|PICKING|SERVER/.test(t)) return 'scan';
    if (t === 'MATCH FINISHED') return 'content';
    return 'idle';
  }

  function renderStatus(flash) {
    if (currentStatus.text !== 'READY UP (MANUAL)') { manualSince = 0; slowReady = false; }
    else if (!manualSince) manualSince = Date.now();
    if (pulseAnim) pulseAnim.playbackRate = rate();
    const tone = currentTone();
    const label = PILL_LABELS[currentStatus.text] || currentStatus.text;
    setTone(tone);
    hud.classList.toggle('busy', /JOINING|IN QUEUE/.test(currentStatus.text));
    hud.classList.toggle('inq', currentStatus.text === 'IN QUEUE');
    const eye = eyeState();
    if (hud.dataset.eye !== eye) {
      hud.dataset.eye = eye;
      if (/^(radar|sleep|scan|away)$/.test(eye)) resetEye();
      eyeX = eyeY = 0;
    }
    syncDroop();
    syncAmbient();
    syncOrbit();
    syncNudge();
    syncGaze();
    statusText.innerText = label;
    renderSub();
    statusWrap.dataset.tip = currentStatus.text;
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
    if (!traceRaf) drawTrace();
    islandSync();
  }

  let wasOn = false;
  renderToggleState = function () {
    if (isBotEnabled && !wasOn) bootUp();
    else if (!isBotEnabled && wasOn) sweep('#f87171', true);
    wasOn = isBotEnabled;
    hud.classList.toggle('off', !isBotEnabled && !pauseReason);
    hud.classList.toggle('run', isBotEnabled);
    syncOrb();
    syncPulse();
    syncTrace();
    renderStatus(false);
  };

  function renderReadyState() {
    arTag.hidden = !isAutoReadyEnabled;
    readyChip.classList.toggle('on', isAutoReadyEnabled);
    readyChip.setAttribute('aria-checked', String(isAutoReadyEnabled));
    readyChip.dataset.tip = isAutoReadyEnabled
      ? 'Auto-Ready is ON: the bot clicks Ready Up for you the moment it appears. Click to turn off.'
      : 'Auto-Ready is OFF: you click Ready Up yourself when a match is found. Click to turn on.';
    renderSub();
    fitWidth();
  }

  let lastTimerKey = null;
  let lastRingKey = '';
  let lastLit = 0;

  const popTick = (t, delay) => t.animate(
    [{ stroke: '#fff', strokeWidth: 4, filter: 'drop-shadow(0 0 4px #fff)' }, { stroke: 'rgba(255,255,255,.14)', strokeWidth: 2.6, filter: 'none' }],
    { duration: 450, delay, easing: 'ease-out' }
  );

  // Ticks ripple outward when the pill opens
  function inhale() {
    ticks.forEach((t, i) => t.animate([
      { strokeWidth: 2.6 },
      { strokeWidth: 4.2, stroke: 'rgba(255,255,255,.7)', offset: 0.4 },
      { strokeWidth: 2.6 }
    ], { duration: 420, delay: i * 28, easing: 'ease-out' }));
  }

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
    sweep('#4ade80');
    if (hud.dataset.skin === 'neon') {
      const on = getComputedStyle(hud).boxShadow;
      const f = [['none', 0], [on, 0.1], ['none', 0.2], [on, 0.35], ['none', 0.45], [on, 0.6], [on, 1]];
      hud.animate(f.map(([boxShadow, offset]) => ({ boxShadow, offset, easing: 'steps(1)' })), { duration: 700 });
    } else {
      hud.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
    }
  }

  function renderTimer(force) {
    syncDroop();
    let text = null;
    let urgent = false;
    let lit = 0;
    let frac = 1;
    if (joinDeadline !== null) {
      const ms = joinDeadline - Date.now();
      const secs = Math.max(0, Math.ceil(ms / 1000));
      text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      urgent = secs <= 10;
      lit = Math.ceil(Math.max(0, Math.min(1, ms / (settings.joinTimeoutMin * 60000))) * TICKS);
      frac = Math.round(Math.max(0, Math.min(1, ms / (settings.joinTimeoutMin * 60000))) * 20) / 20;
    }
    const slow = manualSince > 0 && Date.now() - manualSince > 20000;
    if (slow !== slowReady) { slowReady = slow; setTone(currentTone()); }
    setPanic(urgent || slow);
    // sky -> amber -> red as the join timeout drains
    const ringColor = urgent ? '#ef4444'
      : frac > 0.5 ? '#38bdf8'
      : frac > 0.2 ? mixHex('#eab308', '#38bdf8', (frac - 0.2) / 0.3)
      : mixHex('#ef4444', '#eab308', frac / 0.2);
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

    setRoll(hdrTimer, text || `${clickIntervalMs}ms`);
    if (hud.classList.contains('min')) fitWidth();
    const hot = urgent ? '#ef4444' : '#eab308';
    hdrTimer.style.color = text ? hot : '#38bdf8';
  }

  // --- Settings panel: classic segmented rows (sliding thumb) ---
  function makeRow(label, tip, items, onPick, def) {
    const r = h('div', 'srow', { tip: `${tip} (double-click to reset)` });
    r.appendChild(h('span', 'slabel', { innerText: label }));
    const bar = h('div', 'seg');
    const thumb = h('span', 'thumb');
    bar.appendChild(thumb);
    const buttons = items.map(({ text, value, tip: t }) => {
      const b = h('button', '', { innerText: text });
      if (t) b.dataset.tip = t;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        onPick(value);
      });
      bar.appendChild(b);
      return { b, value };
    });
    bar.addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) onPick(def);
    });

    // Scroll over a row to step through its options
    let wheelAt = 0;
    r.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.timeStamp - wheelAt < 150) return;
      wheelAt = e.timeStamp;
      const i = buttons.findIndex(({ b }) => b.classList.contains('on'));
      const n = buttons[Math.min(buttons.length - 1, Math.max(0, i + Math.sign(e.deltaY)))];
      if (n && n.value !== buttons[i]?.value) onPick(n.value);
    }, { passive: false });

    r.appendChild(bar);
    let current;
    const setActive = (active) => {
      current = active;
      buttons.forEach(({ b, value }) => {
        const on = value === active;
        b.classList.toggle('on', on);
        if (on) {
          thumb.style.width = `${b.offsetWidth}px`;
          thumb.style.transform = `translateX(${b.offsetLeft}px)`;
        }
      });
    };
    return { row: r, setActive, refit: () => setActive(current), pick: onPick };
  }

  function makeAction(label, tip, cls, onClick) {
    const el = h('button', `reset ${cls}`, { innerText: label, tip });
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return { row: el };
  }

  const sizeSeg = makeRow('SIZE', 'HUD size',
    [{ value: 'S', text: 'S', tip: 'Small' }, { value: 'M', text: 'M', tip: 'Medium' }, { value: 'L', text: 'L', tip: 'Large' }],
    (v) => {
      saveSettings({ size: v });
      applySize();
      sizeSeg.setActive(v);
    },
    DEFAULTS.size
  );

  const speedSeg = makeRow('SPEED', 'Minimum delay between Play clicks. Lower = faster.',
    [250, 350, 500].map((ms) => ({ value: ms, text: `${ms}ms`, tip: `Wait ${ms}ms between Play clicks` })),
    (ms) => updateActiveSpeed(ms),
    DEFAULTS.delay
  );

  const timeoutSeg = makeRow('TIMEOUT', 'Stop the bot if it cannot get into the queue in this time',
    [{ value: 1, text: '1m' }, { value: 2, text: '2m' }, { value: 5, text: '5m' }, { value: 0, text: 'Off' }],
    (v) => {
      saveSettings({ joinTimeoutMin: v });
      joinDeadline = null;
      paintTimeout(v);
    },
    DEFAULTS.joinTimeoutMin
  );
  const paintTimeout = (v) => {
    timeoutSeg.setActive(v);
    timeoutSeg.row.classList.toggle('risky', v === 0);
  };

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
    const p = hud.getBoundingClientRect(), g = (from || skinSeg.row).getBoundingClientRect();
    const ax = (g.left + g.width / 2 - p.left) / k, ay = (g.top + g.height / 2 - p.top) / k;
    const at = `${ax}px ${ay}px`;
    const R = coverRadius(ax, ay, hud.offsetWidth, hud.offsetHeight);
    after.animate([{ clipPath: `circle(0px at ${at})` }, { clipPath: `circle(${R}px at ${at})` }], { duration: 520, easing: 'ease-out' })
      .onfinish = () => { hud.style.background = ''; before.remove(); after.remove(); revealing = false; };
  }

  const skinSeg = makeRow('SKIN', 'HUD look',
    [{ value: 'glass', text: 'Glass', tip: 'Frosted glass' }, { value: 'carbon', text: 'Carbon', tip: 'Solid carbon weave' }, { value: 'neon', text: 'Neon', tip: 'Clear body, glowing outline' }, { value: 'liquid', text: 'Liquid', tip: 'Near-clear glass, bright rim' }, { value: 'holo', text: 'Holo', tip: 'Cyan hologram: scanlines, no blur' }, { value: 'minimal', text: 'Flat', tip: 'Minimal: flat solid, no glow or grain' }],
    (v, from) => {
      saveSettings({ skin: v });
      skinReveal(from);
      skinSeg.setActive(v);
    },
    DEFAULTS.skin
  );
  skinSeg.row.classList.add('stack');

  const effectsSeg = makeRow('EFFECTS', 'Full visuals, or Lite: no blur or heavy animations (smoother on slower PCs)',
    [{ value: 'full', text: 'Full' }, { value: 'lite', text: 'Lite', tip: 'No glass blur, grain, gyro or heartbeat' }],
    (v) => {
      saveSettings({ effects: v });
      applyEffects();
      effectsSeg.setActive(v);
    },
    DEFAULTS.effects
  );

  const ambientSeg = makeRow('AMBIENT', 'Soft glow in the eye\u2019s colour on the page edge beside the HUD',
    [{ value: true, text: 'On' }, { value: false, text: 'Off' }],
    (v) => {
      saveSettings({ ambient: v });
      syncAmbient();
      ambientSeg.setActive(v);
    },
    DEFAULTS.ambient
  );

  const scoreSeg = makeRow('SCORE', 'Live score sync: fills in the match score when the site\u2019s own updates are blocked',
    [{ value: true, text: 'On' }, { value: false, text: 'Off' }],
    (v) => {
      saveSettings({ score: v });
      scoreSeg.setActive(v);
    },
    DEFAULTS.score
  );
  const allRows = [sizeSeg, speedSeg, timeoutSeg, scoreSeg, skinSeg, effectsSeg, ambientSeg];

  // --- Radial quick settings around the eye: hold it or right-click it ---
  const SKIN_NAMES = { glass: 'Glass', carbon: 'Carbon', neon: 'Neon', liquid: 'Liquid', holo: 'Holo', minimal: 'Flat' };
  const nextOf = (list, cur) => list[(list.indexOf(cur) + 1) % list.length];
  const RADIAL = [
    { icon: 'zap', run: () => updateActiveSpeed(nextOf([250, 350, 500], clickIntervalMs)), toast: () => `Speed: ${clickIntervalMs}ms`, tip: () => `Speed: ${clickIntervalMs}ms \u00b7 click to change` },
    { icon: 'drop', run: (b) => skinSeg.pick(nextOf(SKINS, settings.skin), b), toast: () => `Skin: ${SKIN_NAMES[settings.skin]}`, tip: () => `Skin: ${SKIN_NAMES[settings.skin]} \u00b7 click to change` },
    { icon: 'size', run: () => sizeSeg.pick(nextOf(['S', 'M', 'L'], settings.size)), toast: () => `Size: ${settings.size}`, tip: () => `Size: ${settings.size} \u00b7 click to change` },
    { icon: 'spark', run: () => effectsSeg.pick(settings.effects === 'lite' ? 'full' : 'lite'), toast: () => `Effects: ${settings.effects === 'lite' ? 'Lite' : 'Full'}`, tip: () => `Effects: ${settings.effects === 'lite' ? 'Lite' : 'Full'} \u00b7 click to switch` },
    { icon: 'gear', run: (b) => { toggleSettings(b); closeRadial(); }, tip: () => 'All settings (open / close)' },
  ];
  const RADIAL_LABELS = [() => `${clickIntervalMs}ms`, () => SKIN_NAMES[settings.skin], () => settings.size, () => (settings.effects === 'lite' ? 'Lite' : 'Full'), () => 'More'];
  const RADIAL_ANGLES = [-150, -30, 30, 90, 150]; // symmetric, and nothing straight up where the timer sits
  radBtns = RADIAL.map((it, i) => {
    const b = h('button', 'rb');
    b.innerHTML = svgIcon(ICONS[it.icon]) + '<span class="rl"></span>';
    const a = (RADIAL_ANGLES[i] * Math.PI) / 180;
    b.style.setProperty('--x', `${Math.round(Math.cos(a) * 62)}px`);
    b.style.setProperty('--y', `${Math.round(Math.sin(a) * 62)}px`);
    b.style.setProperty('--i', String(i));
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      it.run(b);
      refreshRadial();
      if (it.toast) {
        flashTip(b, it.toast());  // say what it changed to
        if (!reduceMotion) b.animate([{ scale: 1 }, { scale: 1.28 }, { scale: 1 }], { duration: 260, easing: 'ease-out' });
      }
    });
    rad.append(b);
    return b;
  });

  function refreshRadial() {
    if (!radBtns) return;
    radBtns.forEach((b, i) => {
      const it = RADIAL[i];
      b.dataset.tip = b.ariaLabel = it.tip();
      b.querySelector('.rl').textContent = RADIAL_LABELS[i]();
      const st = it.state && it.state();
      b.classList.toggle('on', st === 'on');
      b.classList.toggle('off', st === 'off');
      if (tipTarget === b) showTip(b);
    });
  }

  function openRadial() {
    if (radialOpen || collapsed()) return;
    radialOpen = true;
    clearTimeout(hintTimer);
    hideTip();
    refreshRadial();
    hud.classList.add('rad-open');
    islandSync();
  }

  function closeRadial() {
    if (!radialOpen) return;
    radialOpen = false;
    hud.classList.remove('rad-open');
    islandSync();
  }

  window.addEventListener('mousedown', (e) => {
    if (radialOpen && !e.composedPath().includes(ring)) closeRadial();
  }, { signal });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeRadial();
  }, { signal });

  // Weapon wheel: hold the eye, flick toward an icon (it lights up), release to apply it.
  // Releasing near the eye or straight up (no icon there) just leaves the ring open like before.
  function wheelIndex(x, y) {
    const r = ring.getBoundingClientRect();
    const dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2);
    if (Math.hypot(dx, dy) < r.width * 0.3) return -1;
    const a = (Math.atan2(dy, dx) * 180) / Math.PI;
    let best = -1, bd = 40;
    RADIAL_ANGLES.forEach((t, i) => {
      const d = Math.abs(((a - t + 540) % 360) - 180);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }
  window.addEventListener('pointermove', (e) => {
    if (!wheelHeld || !radBtns) return;
    const i = wheelIndex(e.clientX, e.clientY);
    radBtns.forEach((b, j) => b.classList.toggle('aim', j === i));
  }, { signal });
  window.addEventListener('pointerup', (e) => {
    if (!wheelHeld) return;
    wheelHeld = false;
    radBtns.forEach((b) => b.classList.remove('aim'));
    const i = wheelIndex(e.clientX, e.clientY);
    if (i < 0) return;
    radBtns[i].click();
    if (i < radBtns.length - 1) setTimeout(closeRadial, 900); // let the toast show, then fold the ring (the gear closes itself)
  }, { signal });

  const resetSeg = makeAction('RESET', 'Restore size, speed, timeout, score sync, Auto-Ready, skin, effects, ambient and position to defaults', '', () => {
    const patch = {};
    ['autoReady', 'delay', 'size', 'hudSide', 'joinTimeoutMin', 'skin', 'effects', 'ambient', 'score']
      .forEach((k) => { patch[k] = DEFAULTS[k]; });
    saveSettings(patch);
    isAutoReadyEnabled = settings.autoReady;
    clickIntervalMs = settings.delay;
    islandAwake = true;
    refresh();
  });

  const lookTog = h('button', 'shead', { type: 'button' });
  lookTog.innerHTML = 'LOOK<span class="chev">\u203a</span>';
  lookTog.setAttribute('aria-expanded', 'false');
  const look = h('div', 'fold');
  const lookIn = h('div', 'fin');
  look.append(lookIn);
  [sizeSeg, skinSeg, effectsSeg, ambientSeg].forEach((t) => lookIn.appendChild(t.row));
  function setLook(open) {
    look.classList.toggle('open', open);
    lookTog.classList.toggle('open', open);
    lookTog.setAttribute('aria-expanded', String(open));
    if (open) requestAnimationFrame(() => allRows.forEach((t) => t.refit()));
  }
  lookTog.addEventListener('click', (e) => {
    e.stopPropagation();
    setLook(!look.classList.contains('open'));
  });
  pin.append(h('div', 'shead', { textContent: 'BOT' }), speedSeg.row, timeoutSeg.row, scoreSeg.row, lookTog, look);
  const acts = h('div', 'acts');
  acts.appendChild(resetSeg.row);
  pin.appendChild(acts);
  [...pin.children].forEach((el, i) => el.style.setProperty('--i', i));

  function updateActiveSpeed(ms, persist = true) {
    clickIntervalMs = ms;
    if (persist) saveSettings({ delay: ms });
    speedSeg.setActive(ms);
    renderSub();
    renderTimer(true);
  }

  function toggleSettings(from) {
    settingsOpen = !settingsOpen;
    if (settingsOpen) setLook(false); // LOOK starts folded each time
    paintSettings();
    if (settingsOpen) requestAnimationFrame(() => allRows.forEach((t) => t.refit()));
    if (settingsOpen && !reduceMotion) {
      const k = hud.getBoundingClientRect().width / hud.offsetWidth || 1;
      const g = from.getBoundingClientRect();
      const p = panel.getBoundingClientRect();
      const gx = (g.left + g.width / 2 - p.left) / k, gy = (g.top + g.height / 2 - p.top) / k;
      const R = coverRadius(gx, gy, panel.offsetWidth, 11 + pin.scrollHeight); // panel's final size, so the circle always ends fully open
      const at = `${gx}px ${gy}px`;
      panel.animate([{ clipPath: `circle(0px at ${at})` }, { clipPath: `circle(${R}px at ${at})` }], { duration: 420, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  }

  // Stop this HUD's loops if the site removes it and a fresh one is built
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(traceRaf);
    cancelAnimationFrame(trackRaf);
    clearTimeout(islandTimer);
    clearTimeout(snapTimer);
    clearTimeout(avoidTimer);
    clearTimeout(hintTimer);
    clearInterval(nudgeTimer);
    clearInterval(gazeTimer);
    if (pulseAnim) pulseAnim.cancel();
  });

  // --- Assemble ---
  bin.append(row, panel);
  const inner = h('div', 'inner');
  inner.append(header, body, h('div', 'edge'), trace);
  const zzz = h('div', 'zzz');
  zzz.innerHTML = '<i>z</i><i>z</i><i>Z</i>';
  hud.append(inner, zzz);

  // Apply saved state, then dock to corner
  applyEffects();
  applyMinimized();
  applySize();
  applySkin();
  applyAnchor(settings.hudSide);
  document.body.appendChild(host);

  renderReadyState();
  sizeSeg.setActive(settings.size);
  paintTimeout(settings.joinTimeoutMin);
  skinSeg.setActive(settings.skin);
  effectsSeg.setActive(settings.effects);
  ambientSeg.setActive(settings.ambient);
  scoreSeg.setActive(settings.score);
  updateActiveSpeed(clickIntervalMs, false);
  renderToggleState();
  fitWidth(true);
  refreshRadial();
  syncAmbient();

  function refresh() {
    applyEffects();
    applyMinimized();
    applySize();
    applySkin();
    if (!isDragging) applyAnchor(settings.hudSide);
    renderReadyState();
    sizeSeg.setActive(settings.size);
    paintTimeout(settings.joinTimeoutMin);
    updateActiveSpeed(clickIntervalMs, false);
    skinSeg.setActive(settings.skin);
    effectsSeg.setActive(settings.effects);
    ambientSeg.setActive(settings.ambient);
    scoreSeg.setActive(settings.score);
    refreshRadial();
    syncAmbient();
    islandSync();
  }
  function sleep() { islandSync(); }
  hudApi = { renderStatus, renderTimer, refresh, shake, blip, sleep, scored };

  if (!reduceMotion) {
    const k = SIZE_SCALE[settings.size] || 1;
    hud.animate(
      [
        { opacity: 0, transform: `translateY(14px) scale(${k})` },
        { opacity: 1, transform: `scale(${k})` }
      ],
      { duration: 350, easing: 'ease-out' }
    );
    [...header.children, row].forEach((el, i) => el.animate(
      [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
      { duration: 300, delay: 150 + i * 45, easing: 'ease-out', fill: 'backwards' }
    ));
  }

  function avoidSiteUI() {
    lastAvoid = Date.now();
    if (isDragging || document.hidden || !hud.isConnected) return;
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
      applyAnchor(settings.hudSide);
    }
    if (trackRaf) return; // a panel is sliding right now: the frame loop owns the sideways position
    const sc = scanPanels();
    panelElL = sc.elL;
    panelElR = sc.elR;
    if (Math.abs(sc.pl - panelL) > 1 || Math.abs(sc.pr - panelR) > 1) {
      panelL = sc.pl;
      panelR = sc.pr;
      following = false; // not mid-slide: glide there
      applyAnchor(settings.hudSide);
    }
  }

  // Big fixed panels hugging a screen edge (e.g. the missions / alerts drawer): the HUD slides out of their way
  function scanPanels() {
    const cw = document.documentElement.clientWidth, ch = document.documentElement.clientHeight;
    const out = { pl: 0, pr: 0, elL: null, elR: null };
    for (const [x, rightEdge] of [[cw - 6, true], [6, false]]) {
      for (const y of [ch * 0.3, ch * 0.7]) {
        for (const el of document.elementsFromPoint(x, y)) {
          if (el === host || el === document.documentElement || el === document.body) continue;
          let n = el;
          while (n && n !== document.body && getComputedStyle(n).position !== 'fixed') n = n.parentElement;
          if (!n || n === document.body) continue;
          const b = n.getBoundingClientRect();
          if (b.height < ch * 0.6 || b.width < 140 || b.width > cw * 0.7) continue;
          if (rightEdge && b.right >= cw - 6) { const v = Math.round(cw - b.left); if (v > out.pr) { out.pr = v; out.elR = n; } }
          if (!rightEdge && b.left <= 6) { const v = Math.round(b.right); if (v > out.pl) { out.pl = v; out.elL = n; } }
        }
      }
    }
    return out;
  }

  // Cheap per-frame read of the panels already found (no hit-testing)
  function readPanels() {
    const cw = document.documentElement.clientWidth;
    let pl = 0, pr = 0;
    if (panelElR && panelElR.isConnected) {
      const b = panelElR.getBoundingClientRect();
      if (b.width > 0 && b.right >= cw - 6) pr = Math.max(0, Math.round(cw - b.left));
    }
    if (panelElL && panelElL.isConnected) {
      const b = panelElL.getBoundingClientRect();
      if (b.width > 0 && b.left <= 6) pl = Math.max(0, Math.round(b.right));
    }
    return { pl, pr };
  }

  // While a panel slides in or out, follow its edge every frame so the HUD moves WITH it as one motion
  function startTrack() {
    trackStart = performance.now();
    trackUntil = trackStart + 1100;
    rawL = panelL; rawR = panelR;
    if (!trackRaf) trackRaf = requestAnimationFrame(trackStep);
  }
  function trackStep(now) {
    trackRaf = 0;
    if (isDragging || document.hidden || !hud.isConnected) { following = false; return; }
    if (!panelElL && !panelElR && (now - trackStart < 450 || scanTick++ % 3 === 0)) { // not found yet (still off-screen): look every frame at first, then every few
      const sc = scanPanels();
      panelElL = sc.elL;
      panelElR = sc.elR;
    }
    const { pl, pr } = readPanels();
    const dl = pl - rawL, dr = pr - rawR;
    rawL = pl; rawR = pr;
    const smooth = Math.abs(dl) <= 90 && Math.abs(dr) <= 90;
    // lead by one frame: the panel animates on the compositor, slightly ahead of what the page can read
    const tl = smooth ? Math.max(0, pl + dl) : pl;
    const tr = smooth ? Math.max(0, pr + dr) : pr;
    if (tl !== panelL || tr !== panelR) {
      const jump = Math.abs(tl - panelL) > 90 || Math.abs(tr - panelR) > 90; // instant show/hide: glide instead of follow
      following = !jump;
      panelL = tl;
      panelR = tr;
      applyAnchor(settings.hudSide);
      trackUntil = Math.max(trackUntil, now + 350); // keep following while it is still moving
    }
    if (now < trackUntil) trackRaf = requestAnimationFrame(trackStep);
    else { following = false; if (!panelL && !panelR) { panelElL = panelElR = null; } applyAnchor(settings.hudSide); }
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
    if (isDragging || settings.hudSide !== 'right' || panelR > 0) { hud.classList.remove('ghost'); return; }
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
      updateHUDStatus(phase, phase === 'MATCH FINISHED' ? '#22c55e' : '#a78bfa');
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
      updateHUDStatus('READY UP (MANUAL)', '#eab308');
    } else if (!hasClickedReadyUp) {
      if (!isUsable(readyBtn)) return;
      readyBtn.click();
      if (hudApi) hudApi.blip();
      hasClickedReadyUp = true;
      updateHUDStatus('READIED UP', '#22c55e');
      console.log('[AutoQueue] Clicked Ready Up once.');
    } else {
      updateHUDStatus('WAITING ON PLAYERS', '#2dd4bf');
    }
    return;
  }

  // Already searching
  if (snap.cancel) {
    joinDeadline = null;
    updateHUDStatus('IN QUEUE', '#38bdf8');
    return;
  }

  // The Play hub lists many queues: never auto-click Play there
  if (/^\/play(\/|$)/.test(window.location.pathname)) {
    joinDeadline = null;
    updateHUDStatus('PLAY HUB', '#94a3b8');
    return;
  }

  // Another tab owns Play clicking
  if (!isOwner()) {
    joinDeadline = null;
    updateHUDStatus('ACTIVE ELSEWHERE', '#64748b');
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
    updateHUDStatus('JOINING QUEUE...', '#eab308');
    playBtn.click();
    if (hudApi) hudApi.blip();
    lastClickTime = now;
  } else {
    updateHUDStatus('STANDBY', '#94a3b8');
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
      updateHUDStatus(on ? 'STANDBY' : 'PAUSED', on ? '#94a3b8' : '#ef4444');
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
    el.animate([{ color: '#facc15', textShadow: '0 0 12px #facc15' }, {}], { duration: 900, easing: 'ease-out' });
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
