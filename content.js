// --- Config ---
const SIZE_SCALE = { S: 0.8, M: 1, L: 1.2 };
const FADE_OPACITY = { off: 1, dim: 0.4, faint: 0.25 };
const SKINS = ['glass', 'carbon', 'neon', 'liquid', 'holo'];

const DEFAULTS = {
  enabled: false,     // bot on/off, persisted across refreshes
  joinTimeoutMin: 1,  // stop the bot if it can't get into the queue in this many minutes (0 = off)
  fadeLevel: 'off',   // HUD opacity when idle: 'off' | 'dim' | 'faint'
  autoReady: true,
  delay: 350,
  size: 'S',
  minimized: false,
  hudSide: 'right',   // which bottom corner the HUD is docked to: 'left' | 'right'
  island: true,       // idle = small pill; opens on hover or when it needs you
  skin: 'liquid',      // HUD look: 'glass' | 'carbon' | 'neon' | 'liquid'
  layout: 'core',     // 'card' | 'core' (circular reactor dial)
  effects: 'full',    // 'full' | 'lite' (lite = no blur/grain/heavy animations)
  ambient: true,      // soft glow in the eye's colour on the page edge next to the HUD
  dock: 'none',       // 'none' | 'left' | 'right': slim tab on the screen edge (drag the HUD past the edge)
  dockBottom: 24,     // px from the bottom while docked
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
let isMinimized = DEFAULTS.minimized;
let lastClickTime = 0;
let hasClickedReadyUp = false;
let joinDeadline = null;  // timestamp when the join timeout stops the bot
let leftQueueSeen = false;
let banCount = 0;
let pauseReason = null;   // true for a few seconds after an auto-pause (keeps the HUD open so the reason is seen)
let pauseAt = 0;          // when the bot last auto-paused
let autoOpened = false;   // true if the auto-pause expanded a minimized HUD
let pipWin = null;        // Document Picture-in-Picture window while the HUD is popped out

let currentStatus = { text: 'PAUSED', color: '#ef4444' };

let renderToggleState = null;
let hudApi = null;
let hudAbort = null;
let islandAwake = false;  // island mode: true while the HUD is open (hover, settings, needs attention)

// True when the HUD should show as the small pill
function collapsed() {
  if (pipWin) return false;
  return settings.island ? !islandAwake : isMinimized;
}

const CLICKABLE = 'button, div[role="button"], a';
const BAN_PHRASE = 'banned from playing in queues';

// Dock insets: the right side has site UI (toolbar, + button), so leave extra room
const DOCK_PAD = { left: 24, right: 90, bottom: 24 };
const GLIDE = 'cubic-bezier(.22,1,.36,1)'; // smooth decelerate, no overshoot (drop, dock, dodging side panels)

// Plain-English second line under the status (open card only)
const SUBS = {
  'PAUSED': () => (settings.layout === 'core' ? 'Tap the eye to start · hold for settings' : 'Press START or Alt+Q'),
  'STANDBY': 'Waiting for the Play button',
  'JOINING QUEUE...': () => `Clicking Play every ${clickIntervalMs}ms`,
  'IN QUEUE': () => (isAutoReadyEnabled ? 'Searching · auto-ready is on' : 'Searching · you press Ready'),
  'READY UP (MANUAL)': 'Click Ready Up yourself',
  'READIED UP': 'Ready clicked for you',
  'WAITING ON PLAYERS': 'Waiting for the others',
  'ACTIVE ELSEWHERE': 'Another tab is clicking Play',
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
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>'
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

.hud{--tone:#ef4444;--hl:rgba(255,255,255,.12);--r:12px;--open:1;position:fixed;z-index:9999999;width:250px;overflow:hidden;
  background:${GRAIN},linear-gradient(180deg,rgba(255,255,255,.05),rgba(255,255,255,0) 45%),rgba(13,17,23,.95);backdrop-filter:blur(12px) saturate(1.5);
  border:1px solid rgba(255,255,255,.1);border-radius:var(--r);
  box-shadow:inset 0 1px 0 var(--hl),0 2px 6px rgba(0,0,0,.35),var(--sx,0px) 12px 32px rgba(0,0,0,.6);
  font:12px Inter,-apple-system,system-ui,sans-serif;color:#e2e8f0;user-select:none;
  transition:${BASE_TRANSITION}}

.hud.off .ring,.hud.off .status{opacity:.8}
.hud.run{--hl:color-mix(in srgb,var(--tone) 55%,transparent)}
.hud:hover,.hud:has(:focus-visible){opacity:1!important}

/* accent bar: breathes while the bot runs */
.hud::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--tone);pointer-events:none;transition:background .3s ease}
.hud.run::before{animation:aq-breathe 2.4s ease-in-out infinite}
@keyframes aq-breathe{50%{opacity:.4}}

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

/* header: ring + status + (minimized extras) + gear + minimize */
.hdr{display:flex;align-items:center;gap:6px;padding:6px 10px 6px 12px;cursor:grab;
  background-color:color-mix(in srgb,var(--tone) 9%,rgba(255,255,255,.04));border-bottom:1px solid rgba(255,255,255,.08);
  transition:border-color .28s ease,background-color .3s ease,padding .28s ease}
.min .hdr{border-bottom-color:transparent}
.ring{position:relative;display:flex;flex-shrink:0;width:28px;height:28px;transition:width .35s ${SPRING_SOFT},height .35s ${SPRING_SOFT}}
.ring svg{width:100%;height:100%;overflow:visible}
.tick{stroke:rgba(255,255,255,.14);stroke-width:2.6;stroke-linecap:round;transition:stroke .25s ease,filter .25s ease}
.tick.lit{filter:drop-shadow(0 0 3px var(--rc,#38bdf8))}
.halo{fill:none;stroke:var(--tone);stroke-width:1;opacity:.3;transition:stroke .3s ease}
.ping{fill:none;stroke:var(--tone);stroke-width:1.5;opacity:0;transform-box:fill-box;transform-origin:center}

/* sentinel eye: closed while paused, opens when the bot runs, pupil follows the cursor */
.lid{transform-box:fill-box;transform-origin:center;transform:scaleY(var(--open));transition:transform .45s ${SPRING_SOFT}}
.blink{transform-box:fill-box;transform-origin:center}
.sclera{fill:rgba(255,255,255,.07);stroke:var(--tone);stroke-width:1.3;vector-effect:non-scaling-stroke;transition:stroke .3s ease}
.pgroup{transition:transform .14s ease-out}
.pupil{fill:var(--tone);transform-box:fill-box;transform-origin:center;transition:fill .3s ease,opacity .25s ease}
.hud[data-eye=sleep]{--open:.1}
.hud[data-eye=sleep] .pupil{opacity:0}
.hud[data-eye=focus]{--open:.6}

.status{flex:1;min-width:0;display:flex;align-items:center;gap:6px}
.min .status{flex:0 0 auto}
.txt{min-width:0;display:flex;flex-direction:column;justify-content:center}
.stext{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font:800 11px ui-monospace,SFMono-Regular,Menlo,monospace;text-transform:uppercase;letter-spacing:.12em;color:var(--tone);transition:color .3s ease,text-shadow .3s ease}
.ssub{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px;
  font:600 9px/1.2 Inter,-apple-system,system-ui,sans-serif;letter-spacing:.2px;color:#94a3b8}
.min .ssub{display:none}
.hud.run .stext{text-shadow:0 0 8px color-mix(in srgb,var(--tone) 60%,transparent)}
.hx{display:none}
.min .hx{display:inline-block}
.hx.num{min-width:38px;text-align:right}
.tag{flex-shrink:0;font-size:10px;font-weight:800;padding:1px 5px;border-radius:4px;
  color:#4ade80;background:rgba(34,197,94,.2);border:1px solid rgba(34,197,94,.4)}
.ibtn{position:relative;overflow:hidden;display:flex;align-items:center;justify-content:center;width:24px;height:24px;flex-shrink:0;
  border-radius:6px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);color:#f1f5f9;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.14),inset 0 -1px 0 rgba(0,0,0,.3)}
.ibtn:active,.chip:active,.reset:active{box-shadow:inset 0 2px 4px rgba(0,0,0,.45)}
.ibtn svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;transition:transform .25s ease}
.gear.on svg{transform:rotate(90deg)}
.min .gear{display:none}
.island .mbtn{display:none}

/* orb: paused + collapsed = just the ring */
.hud.orb .status,.hud.orb .hx,.hud.orb .gear,.hud.orb .mbtn{display:none}
.hud.orb .hdr{padding:6px;border-bottom:0}
.hud.orb::before,.hud.orb .trace{display:none}
.hud.orb[data-skin]{--r:999px}

/* body */
.body{width:248px;display:grid;grid-template-rows:1fr;padding:10px 12px;overflow:hidden;
  transition:grid-template-rows .32s cubic-bezier(.2,.8,.2,1),opacity .2s ease,padding .32s cubic-bezier(.2,.8,.2,1),visibility .32s}
.bin{min-height:0;overflow:hidden;display:flex;flex-direction:column;gap:10px}
.min .body{grid-template-rows:0fr;opacity:0;visibility:hidden;padding-top:0;padding-bottom:0}
.row{display:flex;align-items:stretch;gap:6px}
.go{--glow:rgba(34,197,94,.5);--bevel:inset 0 1px 0 rgba(255,255,255,.28),inset 0 -2px 0 rgba(0,0,0,.25);position:relative;overflow:hidden;flex:1;padding:9px 0;font-size:12px;font-weight:800;letter-spacing:.8px;color:#fff;
  background:#16a34a;border-radius:8px;box-shadow:var(--bevel);
  transition:transform .35s ${SPRING},filter .15s ease,box-shadow .2s ease,translate .15s ease}
.go.stop{--glow:rgba(239,68,68,.55);background:linear-gradient(110deg,#dc2626 35%,#f87171 50%,#dc2626 65%) 0 0/250% 100%;animation:aq-shimmer 2.4s linear infinite}
@keyframes aq-shimmer{from{background-position:0% 0}to{background-position:100% 0}}
.go:hover{filter:brightness(1.12);box-shadow:var(--bevel),0 0 12px var(--glow)}
.go:active{box-shadow:inset 0 2px 6px rgba(0,0,0,.5),0 0 4px var(--glow)}
.timer{display:flex;align-items:center;color:#eab308}
.chip{position:relative;overflow:hidden;display:flex;align-items:center;padding:0 9px;
  font-size:10px;font-weight:800;letter-spacing:.4px;white-space:nowrap;border-radius:8px;
  color:#cbd5e1;background:rgba(148,163,184,.15);border:1px solid rgba(148,163,184,.3);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.1),inset 0 -1px 0 rgba(0,0,0,.25)}
.chip.on{color:#4ade80;background:rgba(34,197,94,.2);border-color:rgba(34,197,94,.4)}
.chip:hover{filter:brightness(1.2)}
.glabel{position:relative;display:inline-block;transition:translate .15s ease}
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

.tip{position:fixed;left:0;top:0;z-index:10000000;max-width:220px;padding:5px 8px;border-radius:6px;
  background:#0b1220;border:1px solid rgba(255,255,255,.15);box-shadow:0 4px 14px rgba(0,0,0,.6);
  color:#e2e8f0;font:600 11px/1.35 Inter,-apple-system,system-ui,sans-serif;
  pointer-events:none;opacity:0;visibility:hidden;transform:scale(.88);transform-origin:var(--ax,50%) 100%;
  transition:opacity .12s ease,transform .22s ${SPRING}}
.tip.below{transform-origin:var(--ax,50%) 0}
.tip.show{opacity:1;visibility:visible;transform:none}
.tip::after{content:'';position:absolute;left:var(--ax,50%);width:8px;height:8px;background:#0b1220;border:1px solid rgba(255,255,255,.15);transform:translateX(-50%) rotate(45deg)}
.tip:not(.below)::after{bottom:-5px;border-top:0;border-left:0}
.tip.below::after{top:-5px;border-bottom:0;border-right:0}

/* skins: glass is the default look above */
.hud[data-skin=carbon]{--r:6px;background:repeating-linear-gradient(45deg,rgba(255,255,255,.035) 0 2px,transparent 2px 6px),#0b0d10;
  backdrop-filter:none;border-color:rgba(255,255,255,.14)}
.hud[data-skin=carbon] .go,.hud[data-skin=carbon] .chip,.hud[data-skin=carbon] .ibtn,.hud[data-skin=carbon] .seg{border-radius:4px}
.hud[data-skin=neon]{background:rgba(8,10,14,.5);backdrop-filter:blur(10px);
  border-color:color-mix(in srgb,var(--tone) 70%,transparent);
  box-shadow:0 0 0 1px color-mix(in srgb,var(--tone) 35%,transparent),0 0 16px color-mix(in srgb,var(--tone) 40%,transparent),inset 0 0 14px color-mix(in srgb,var(--tone) 16%,transparent)}
.hud[data-skin=neon].drag{box-shadow:0 0 0 1px color-mix(in srgb,var(--tone) 35%,transparent),0 0 28px color-mix(in srgb,var(--tone) 55%,transparent),inset 0 0 14px color-mix(in srgb,var(--tone) 16%,transparent)}
/* liquid: near-clear glass, bright specular rim, inner refraction shading */
.hud[data-skin=liquid]{--r:18px;--ac:#7dd3fc;
  background:linear-gradient(135deg,rgba(255,255,255,.16),rgba(255,255,255,.03) 42%,rgba(255,255,255,.07)),rgba(40,52,72,.26);
  backdrop-filter:blur(20px) saturate(1.9) brightness(1.1);border-color:rgba(255,255,255,.3);
  box-shadow:inset 0 1px 1px rgba(255,255,255,.7),inset 0 -1px 1px rgba(255,255,255,.2),inset 1px 0 1px rgba(255,255,255,.28),inset -1px 0 1px rgba(255,255,255,.14),
    inset 0 14px 26px -14px rgba(255,255,255,.34),inset 0 -16px 24px -16px rgba(0,0,0,.4),0 2px 6px rgba(0,0,0,.25),var(--sx,0px) 14px 36px rgba(0,0,0,.4)}
.hud[data-skin=liquid]::after{content:'';position:absolute;inset:0;border-radius:inherit;pointer-events:none;mix-blend-mode:screen;opacity:.55;
  background:radial-gradient(130% 70% at 18% -12%,rgba(255,255,255,.4),transparent 55%)}
.hud[data-skin=liquid] .hdr{background-color:transparent;border-bottom-color:rgba(255,255,255,.14)}
.hud[data-skin=liquid] .stext{font-weight:900;letter-spacing:.1em;text-shadow:0 1px 3px rgba(0,0,0,.55)}
.hud[data-skin=liquid] .ssub{color:#cbd5e1;text-shadow:0 1px 2px rgba(0,0,0,.5)}
.hud[data-skin=liquid] .tick{stroke:rgba(255,255,255,.3)}
.hud[data-skin=liquid] .ibtn,.hud[data-skin=liquid] .chip{background:rgba(255,255,255,.12);border-color:rgba(255,255,255,.3);box-shadow:inset 0 1px 1px rgba(255,255,255,.5),inset 0 -1px 1px rgba(0,0,0,.18)}

.inner{width:100%}


/* pill breathing glow while running */
@keyframes aq-glow{50%{box-shadow:inset 0 1px 0 var(--hl),0 2px 6px rgba(0,0,0,.35),var(--sx,0px) 12px 32px rgba(0,0,0,.6),0 0 16px color-mix(in srgb,var(--tone) 50%,transparent)}}
.hud.run.min:not([data-skin=neon]){animation:aq-glow 3s ease-in-out infinite}

/* round 4 */
.tick.hot{stroke:var(--tone);filter:drop-shadow(0 0 3px var(--tone))}
.tick.wave{stroke:color-mix(in srgb,var(--tone) 50%,transparent)}
.gear:not(.on):hover svg{transform:rotate(30deg)}
.hud:not([data-skin=liquid]){--ac:#38bdf8}
.hud[data-skin=carbon]{--ac:#fbbf24}
.hud[data-skin=neon]{--ac:var(--tone)}
.ibtn:hover,.ibtn.on{background:color-mix(in srgb,var(--ac) 25%,transparent);border-color:var(--ac);color:var(--ac)}
.hud.min:not([data-skin=carbon]){--r:22px}

/* round 5 */
.halo{transform-box:fill-box;transform-origin:center;transition:stroke .3s ease,opacity .3s ease,transform .3s ease}
.hud:hover .halo{opacity:.7;transform:scale(1.25)}
.hud[data-skin=carbon] .stext{font-weight:900;letter-spacing:.06em}
.hud[data-skin=neon] .stext{letter-spacing:.2em;text-shadow:0 0 8px color-mix(in srgb,var(--tone) 70%,transparent)}
.hud[data-skin=carbon] .tick{stroke-linecap:butt}
.hud[data-skin=neon] .tick{stroke-width:3.2}
.hud[data-skin=neon] .tick.lit{filter:drop-shadow(0 0 5px var(--rc,#38bdf8))}
.hud[data-skin=glass]:has(.panel.open){backdrop-filter:blur(20px) saturate(1.5)}
.hud[data-skin=neon]:has(.panel.open){backdrop-filter:blur(18px)}
.go,.chip,.seg{border-radius:max(4px,calc(var(--r) - 4px))}
.ibtn,.reset,.thumb,.seg button{border-radius:max(3px,calc(var(--r) - 6px))}

/* round 6: orb float */
@keyframes aq-bob{50%{translate:0 -1.5px}}
.hud.orb{animation:aq-bob 3.4s ease-in-out infinite}
.hud.orb.drag{animation:none}

/* round 7: core layout (the ring is the whole HUD; tap it to start/stop) */
.hud[data-layout=core]{--r:28px;width:250px}
.hud[data-layout=core]::before{display:none}
.hud[data-layout=core] .hdr{position:relative;flex-direction:column;justify-content:center;gap:4px;padding:30px 10px 12px;background:none;border-bottom-color:transparent}
.hud[data-layout=core].min .hdr{padding:10px 10px 14px}
.hud[data-layout=core].min:not([data-skin=carbon]){--r:30px}
.meta{display:contents}
.hud[data-layout=core].min .meta{display:flex;align-items:center;justify-content:center;gap:6px}
.hud.orb .meta{display:none}
.hud[data-layout=core].min .meta .hx{position:static;left:auto;top:auto;transform:none;min-width:0;padding:0;border:0;background:none;font-size:9px;letter-spacing:.14em;font-weight:800}
.hud[data-layout=core].min .meta .tag:not([hidden])+.hx::before{content:'·';margin-right:6px;color:#94a3b8;opacity:.6}
.hud[data-layout=core] .ring{width:88px;height:88px;cursor:pointer}
.hud[data-layout=core] .sclera{stroke-width:2.2}
.hud[data-layout=core] .status{flex:none;width:100%;justify-content:center;text-align:center}
.hud[data-layout=core] .txt{align-items:center;max-width:100%}
.hud[data-layout=core]:not(.min) .hx{display:inline-block;position:absolute;top:11px}
.hud[data-layout=core] .hx.tag{left:12px}
.hud[data-layout=core] .hx.num{left:50%;min-width:0;transform:translateX(-50%);text-align:center}
.hud[data-layout=core] .gear{position:absolute;top:6px;right:8px}
.hud[data-layout=core] .mbtn{position:absolute;top:6px;right:38px}
.hud[data-layout=core] .row{justify-content:center}
.hud[data-layout=core] .row .go,.hud[data-layout=core] .row .timer{display:none}
.hud[data-layout=core] .row .chip{padding:6px 14px}
.hud[data-layout=core].orb .hdr{padding:8px}
.hud[data-layout=core].orb{--r:999px}

/* collapsed core: shrink the eye so the idle HUD stays out of the way (hover/open size is unchanged) */
.hud[data-layout=core].min .ring{width:40px;height:40px}
.hud[data-layout=core].min .hdr{padding:8px 10px 10px;gap:2px}
.hud[data-layout=core].min .stext{font-size:10px}

/* call to action: while paused and open, a soft ripple on the eye says 'tap me' */
.hud[data-layout=core] .ring::after{content:'';position:absolute;inset:6px;border-radius:50%;border:1.5px solid var(--tone);opacity:0;pointer-events:none}
.hud[data-layout=core]:not(.min):not(.run) .ring::after{animation:aq-cta 2s ease-out infinite}
@keyframes aq-cta{0%{transform:scale(.75);opacity:.7}100%{transform:scale(1.3);opacity:0}}
.hud[data-layout=core].run.min{animation:none}

/* gyroscope: two thin rings precess inside the core while IN QUEUE (core only; replaces the orbit tick there) */
.gyro{display:none;position:absolute;inset:25%;perspective:140px;pointer-events:none}
.hud[data-layout=core].inq .gyro{display:block}
.gyro i{position:absolute;inset:0;border:1px solid var(--tone);border-radius:50%;opacity:.5}
.gyro i:nth-child(1){animation:aq-g1 4s linear infinite}
.gyro i:nth-child(2){animation:aq-g2 5.5s linear infinite}
@keyframes aq-g1{from{transform:rotateZ(0deg) rotateY(72deg)}to{transform:rotateZ(360deg) rotateY(72deg)}}
@keyframes aq-g2{from{transform:rotateZ(60deg) rotateX(72deg)}to{transform:rotateZ(-300deg) rotateX(72deg)}}

/* open core HUD: the Auto-Ready chip already shows the state, so the AUTO tag is only for the collapsed pill */
.hud[data-layout=core]:not(.min) .hx.tag{display:none}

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
.hud[data-eye=radar] .pupil{animation:aq-radar 2.6s ease-in-out infinite}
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
.hud.rad-open .status,.hud.rad-open .hx,.hud.rad-open .gear,.hud.rad-open .mbtn{opacity:.12;pointer-events:none}
.status,.hx,.gear,.mbtn{transition:opacity .2s ease}

/* island morph: collapsed + active = a slim capsule (eye left, label and clock right) */
.hud[data-layout=core].min:not(.orb) .hdr{display:grid;grid-template-columns:auto auto;grid-template-areas:"ring status" "ring meta";
  column-gap:9px;row-gap:2px;align-items:center;justify-content:start;justify-items:start;padding:7px 16px 7px 8px;gap:2px 9px}
.hud[data-layout=core].min:not(.orb) .ring{grid-area:ring;width:36px;height:36px}
.hud[data-layout=core].min:not(.orb) .status{grid-area:status;width:auto;justify-content:flex-start;text-align:left}
.hud[data-layout=core].min:not(.orb) .txt{align-items:flex-start}
.hud[data-layout=core].min:not(.orb) .meta{grid-area:meta;display:flex;justify-content:flex-start}
.hud[data-layout=core].min:not(.orb) .stext{font-size:10px}
.meta,.meta .hx,.stext{white-space:nowrap}
.wv{display:none;align-items:center;gap:2px;height:11px}
.wv i{width:2px;height:100%;border-radius:1px;background:var(--tone);transform:scaleY(.25);animation:aq-wv 1s ease-in-out infinite}
.wv i:nth-child(2){animation-delay:-.2s}.wv i:nth-child(3){animation-delay:-.55s}.wv i:nth-child(4){animation-delay:-.8s}
@keyframes aq-wv{50%{transform:scaleY(1)}}
.hud.min.inq .wv{display:flex}
.hud.lite .wv i{animation:none;transform:scaleY(.6)}

/* edge dock: a slim glowing tab on the screen edge that slides out when you come near */
.hud.glide,.hud.docked{transition:${BASE_TRANSITION},left .45s ${GLIDE},right .45s ${GLIDE}}
.hud.docked.min{border-color:color-mix(in srgb,var(--tone) 80%,transparent)!important;
  box-shadow:0 0 0 1px color-mix(in srgb,var(--tone) 30%,transparent),0 0 16px color-mix(in srgb,var(--tone) 55%,transparent)!important}
.hud.dock-ready{box-shadow:0 0 0 2px color-mix(in srgb,var(--tone) 75%,transparent),0 0 26px color-mix(in srgb,var(--tone) 60%,transparent)!important}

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
.hud[data-skin=holo] .hdr{background-color:transparent}
.hud[data-skin=holo] .stext{letter-spacing:.14em;text-shadow:-1px 0 rgba(255,60,120,.6),1px 0 rgba(34,230,255,.6)}
.hud[data-skin=holo] .tick{stroke:rgba(103,232,249,.3)}
.hud[data-skin=holo][data-layout=core].min:not(.orb){--r:14px}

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
.hud.lite.orb,.hud.lite.run.min{animation:none!important}

/* pop-out: HUD fills the Picture-in-Picture window */
.hud.pip{position:fixed!important;inset:0!important;width:auto!important;height:auto!important;transform:none!important;scale:none!important;rotate:none!important;
  --r:0px!important;border-radius:0!important;box-shadow:none!important;opacity:1!important;animation:none!important}
.hud.pip .gear,.hud.pip .mbtn,.hud.pip .edge{display:none}
.hud.pip .hdr{cursor:default}

/* native squircle corners (Chromium 139+) on the small controls; the big glass panel stays a plain rounded rect (faster to paint) */
@supports (corner-shape:squircle){
  .go,.chip,.ibtn,.reset,.seg{corner-shape:squircle}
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
      if (![0, 1, 2, 5].includes(settings.joinTimeoutMin)) settings.joinTimeoutMin = 5;
      if (FADE_OPACITY[settings.fadeLevel] === undefined) settings.fadeLevel = 'dim';
      if (settings.hudSide !== 'left' && settings.hudSide !== 'right') settings.hudSide = 'left';
      settings.island = settings.island !== false;
      if (!SKINS.includes(settings.skin)) settings.skin = 'glass';
      if (settings.layout !== 'core') settings.layout = 'card';
      if (settings.effects !== 'lite') settings.effects = 'full';
      settings.ambient = settings.ambient !== false;
      if (!['none', 'left', 'right'].includes(settings.dock)) settings.dock = 'none';
      if (!Number.isFinite(settings.dockBottom)) settings.dockBottom = 24;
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
  if (isMinimized) { // expand so the reason is visible
    isMinimized = false;
    autoOpened = true;
    saveSettings({ minimized: false });
    if (hudApi) hudApi.refresh();
  }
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
  if (!document.body || document.getElementById('aq-host') || pipWin) return;

  // Clean up listeners from a previous HUD instance
  if (hudAbort) hudAbort.abort();
  hudAbort = new AbortController();
  const { signal } = hudAbort;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Shadow DOM host: isolates the HUD from the site's CSS
  const host = h('div');
  host.id = 'aq-host';
  host.style.all = 'initial';
  const root = host.attachShadow({ mode: 'open' });
  const hud = h('div', 'hud');
  const tipEl = h('div', 'tip');
  const amb = h('div', 'amb');
  root.append(h('style', '', { textContent: HUD_CSS }), amb, hud, tipEl);

  // --- Positioning ---
  let snapTimer = null;
  let isDragging = false;
  let lift = 0; // px the HUD is nudged up to clear site UI
  let pushX = 0; // how far the drag is pushing past a screen edge (dock gesture)
  let panelL = 0, panelR = 0; // width of a big site panel on the left / right edge (the HUD slides out of its way)

  const setTone = (t) => { hud.style.setProperty('--tone', t); amb.style.setProperty('--tone', t); };

  // Docked tab: only an 18px sliver peeks from the screen edge while idle; fully visible when awake
  function dockOffset() {
    if (!collapsed()) return 10;
    return -Math.round(pillWidth() * (SIZE_SCALE[settings.size] || 1) - 18);
  }

  function applyAnchor(side) {
    const docked = settings.dock !== 'none' && !pipWin;
    if (docked) side = settings.dock;
    hud.classList.toggle('docked', docked && !isDragging);
    hud.classList.toggle('glide', !isDragging);
    const edge = docked ? dockOffset() : 0;
    css(hud, {
      top: 'auto',
      bottom: `${(docked ? settings.dockBottom : DOCK_PAD.bottom) + lift}px`,
      left: side === 'left' ? `${docked ? edge + panelL : Math.max(DOCK_PAD.left, panelL + 14)}px` : 'auto',
      right: side === 'right' ? `${docked ? edge + panelR : Math.max(DOCK_PAD.right, panelR + 14)}px` : 'auto',
      transformOrigin: `bottom ${side}`
    });
    hud.style.setProperty('--sx', side === 'left' ? '8px' : '-8px');
    syncAmbient();
  }

  // Ambient light: the eye's colour bleeds onto the page edge beside the HUD (opacity only, so it is cheap)
  function syncAmbient() {
    const t = currentStatus.text;
    let level = 0;
    if (settings.ambient && !pipWin) {
      if (!isBotEnabled) level = pauseReason ? 0.42 : 0;
      else if (/STANDBY/.test(t)) level = 0.16;
      else if (/JOINING/.test(t)) level = 0.26;
      else if (t === 'IN QUEUE') level = 0.3;
      else if (/READY UP \(MANUAL\)/.test(t)) level = 0.6;
      else level = 0.26;
    }
    const side = settings.dock !== 'none' ? settings.dock : settings.hudSide;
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

  function applyLayout() {
    hud.dataset.layout = settings.layout;
    ring.dataset.tip = settings.layout === 'core' ? 'Tap: start / stop (Alt+Q) · Hold or right-click: quick settings · Middle-click: Auto-Ready' : 'Bot state · double-click to start/stop';
    if (settings.layout !== 'core') closeRadial();
    syncOrbit();
    applyEffects();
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
    pushX = ox;
    hud.classList.toggle('dock-ready', Math.abs(ox) > 28);
    css(hud, {
      left: `${safeLeft}px`, top: `${safeTop}px`, bottom: 'auto', right: 'auto',
      transformOrigin: `${ox > 1 ? 'right' : 'left'} ${oy > 1 ? 'bottom' : 'top'}`,
      scale: over ? `${1 - Math.min(Math.abs(ox), 80) / 400} ${1 - Math.min(Math.abs(oy), 80) / 400}` : ''
    });
  }

  function resetToDefault() {
    clearTimeout(snapTimer);
    saveSettings({ hudSide: DEFAULTS.hudSide, dock: 'none' });
    applyAnchor(DEFAULTS.hudSide);
  }

  function snapToCorner(flick) {
    const rect = hud.getBoundingClientRect();
    const k = SIZE_SCALE[settings.size] || 1;
    const cw = document.documentElement.clientWidth, ch = document.documentElement.clientHeight; // what fixed left/right/bottom are measured from (excludes the scrollbar)
    const side = flick || (rect.left + rect.width / 2 < window.innerWidth / 2 ? 'left' : 'right');
    const targetLeft = side === 'left' ? Math.max(DOCK_PAD.left, panelL + 14) : cw - hud.offsetWidth * k - Math.max(DOCK_PAD.right, panelR + 14);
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

  function snapToDock(side) {
    const k = SIZE_SCALE[settings.size] || 1;
    const rect = hud.getBoundingClientRect();
    const maxBottom = Math.max(DOCK_PAD.bottom, window.innerHeight - 560 * k - 12); // leave room for the HUD to open upwards
    const bottom = Math.round(Math.min(maxBottom, Math.max(DOCK_PAD.bottom, window.innerHeight - rect.bottom)));
    saveSettings({ dock: side, hudSide: side, dockBottom: bottom });
    const w = hud.offsetWidth * k;
    const cw = document.documentElement.clientWidth, ch = document.documentElement.clientHeight;
    hud.style.transition = `${BASE_TRANSITION}, rotate 0.25s ease-out, left 0.42s ${GLIDE}, top 0.42s ${GLIDE}`;
    css(hud, {
      left: `${side === 'left' ? 10 + panelL : cw - w - 10 - panelR}px`,
      top: `${ch - hud.offsetHeight * k - bottom - lift}px`,
      right: 'auto', bottom: 'auto', scale: ''
    });
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => {
      hud.style.transition = '';
      if (!isDragging) { applyAnchor(side); islandSync(); wake(1200); }
    }, 440);
  }

  // --- Idle fade ---
  let fadeTimer = null;
  let hovering = false;
  let near = false; // cursor within 30px of the HUD (island proximity wake)

  function wake(ms = 2500) {
    clearTimeout(fadeTimer);
    hud.style.opacity = '1';
    if (hovering || isDragging || settings.fadeLevel === 'off') return;
    fadeTimer = setTimeout(() => { hud.style.opacity = String(FADE_OPACITY[settings.fadeLevel]); }, ms);
  }

  hud.addEventListener('mouseenter', () => { hovering = true; wake(); islandSync(); });
  hud.addEventListener('mouseleave', () => { hovering = false; wake(1200); islandSync(); });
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
  function flashTip(el, text) { clearTimeout(flashTimer); showTip(el, text); flashTimer = setTimeout(hideTip, 1400); }

  function showTip(t, text = t.dataset.tip) {
    clearTimeout(warmTimer);
    warm = true;
    css(tipEl, { left: '0px', top: '0px' });
    tipEl.textContent = text;
    const vw = (host.ownerDocument.defaultView || window).innerWidth; // the PiP window has its own width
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
    if (settings.layout === 'core') {
      if (hud.classList.contains('orb')) return 58; // ring 40 + padding 16 + border 2 = a perfect circle
      // capsule: eye 36 + gap 9 + the wider of (label, clock row) + paddings
      const iconW = statusIcon.el.offsetWidth > 0 ? statusIcon.el.offsetWidth + 6 : 0;
      const lab = iconW + statusText.scrollWidth;
      const mk = [...meta.children].filter((c) => c.offsetWidth > 0);
      const mw = mk.reduce((sum, c) => sum + c.offsetWidth, 0) + Math.max(0, mk.length - 1) * 6;
      return Math.max(120, Math.ceil(36 + 9 + Math.max(lab, mw) + 8 + 16 + 4));
    }
    if (hud.classList.contains('orb')) return 42; // ring 28 + padding 12 + border 2 = a perfect circle
    const kids = [...header.children].flatMap((c) => (c.classList.contains('meta') ? [...c.children] : [c])).filter((c) => c.offsetWidth > 0);
    const w = kids.reduce((sum, c) => sum + c.offsetWidth, 0) + (kids.length - 1) * 6 + 24;
    return Math.max(110, Math.ceil(w));
  }

  function fitWidth(instant) {
    if (!hud.isConnected) return;
    if (instant) hud.style.transition = 'none';
    hud.style.width = collapsed() ? `${pillWidth()}px` : '';
    if (settings.dock !== 'none' && !isDragging && !pipWin) applyAnchor(settings.hudSide);
    if (instant) { void hud.offsetWidth; hud.style.transition = ''; }
  }

  const setIcon = (btn, key) => { btn.innerHTML = svgIcon(ICONS[key]); };

  // Orb: paused + collapsed (and not just auto-paused) = just the ring
  function syncOrb() {
    hud.classList.toggle('orb', collapsed() && !isBotEnabled && !pauseReason);
  }

  // --- Header: ring + status + minimized extras + gear + minimize ---
  const header = h('div', 'hdr', { tip: 'Drag to move, double-click to reset position' });

  const ring = h('span', 'ring', { tip: 'Bot state · double-click to start/stop' });
  let longPressed = false, pressTimer = null, pressAt = null, radialOpen = false, radBtns = null;
  let holdAnim = null;
  const cancelPress = () => {
    clearTimeout(pressTimer);
    pressAt = null;
    if (holdAnim) { holdAnim.cancel(); holdAnim = null; }
  };
  ring.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || settings.layout !== 'core' || collapsed() || pipWin || e.target.closest('.rb')) return;
    pressAt = { x: e.clientX, y: e.clientY };
    if (!reduceMotion) holdAnim = ring.animate([{ scale: 1 }, { scale: 0.88 }], { duration: 480, easing: 'ease-out', fill: 'forwards' }); // the eye presses in while you hold
    pressTimer = setTimeout(() => {
      longPressed = true;
      if (holdAnim) { holdAnim.cancel(); holdAnim = null; }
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
    if (settings.layout !== 'core') return;
    e.stopPropagation();
    if (e.target.closest('.rb')) return;               // radial buttons handle themselves
    if (longPressed) { longPressed = false; return; }  // the click that ends a long-press
    if (radialOpen) { closeRadial(); return; }
    toggleBot();
  });
  ring.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    if (settings.layout !== 'core') toggleBot();
  });
  const tickMarks = Array.from({ length: TICKS }, (_, i) => `<line class="tick" x1="14" y1="1.5" x2="14" y2="4.5" transform="rotate(${i * (360 / TICKS)} 14 14)"/>`).join('');
  const EYE = 'M8.5 14Q14 8.6 19.5 14Q14 19.4 8.5 14Z';
  ring.innerHTML = `<svg viewBox="0 0 28 28" aria-hidden="true">${tickMarks}<clipPath id="aqeye"><path d="${EYE}"/></clipPath><circle class="halo" cx="14" cy="14" r="6.5"/><circle class="ping" cx="14" cy="14" r="4"/><g class="lid"><g class="blink"><path class="sclera" d="${EYE}"/><g clip-path="url(#aqeye)"><g class="pgroup"><circle class="pupil" cx="14" cy="14" r="2.7"/></g></g></g></g></svg>`;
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
    if (settings.layout === 'core' && !pipWin) { e.preventDefault(); if (radialOpen) closeRadial(); else openRadial(); }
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

  const gear = h('button', 'ibtn gear', { tip: 'Settings', ariaLabel: 'Settings' });
  setIcon(gear, 'gear');
  const min = h('button', 'ibtn mbtn');

  const meta = h('div', 'meta');
  const wv = h('span', 'wv');
  wv.innerHTML = '<i></i><i></i><i></i><i></i>';
  meta.append(arTag, hdrTimer, wv);
  header.append(ring, statusWrap, meta, gear, min);

  // --- Sentinel eye: pupil follows the cursor, blinks now and then ---
  let eyeAt = 0, eyeRect = null, eyeRectAt = 0, eyeX = 0, eyeY = 0;
  window.addEventListener('pointermove', (e) => {
    if (reduceMotion || !isBotEnabled || hud.dataset.eye === 'radar' || e.timeStamp - eyeAt < 40) return;
    eyeAt = e.timeStamp;
    if (!eyeRect || e.timeStamp - eyeRectAt > 400) { eyeRect = ring.getBoundingClientRect(); eyeRectAt = e.timeStamp; }
    const r = eyeRect;
    const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 160);
    const px = Math.round((dx / d) * 2.4 * k * 4) / 4, py = Math.round((dy / d) * 1.1 * k * 4) / 4;
    if (px === eyeX && py === eyeY) return;
    eyeX = px; eyeY = py;
    pupilGroup.style.transform = `translate(${px}px, ${py}px)`;
  }, { signal });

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
  let offsetX = 0, offsetY = 0;
  let vx = 0, lastMoveAt = 0, tiltTimer = null;
  let pending = null;

  header.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('button') || pipWin) return;
    pending = { x: e.clientX, y: e.clientY };
  });

  function beginDrag(p) {
    clearTimeout(snapTimer);
    isDragging = true;
    moved = false;
    hud.classList.add('drag');
    hud.classList.remove('docked', 'glide');
    pushX = 0;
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
    wake();
  }

  window.addEventListener('mousemove', (e) => {
    if (pending) {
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
    hud.classList.remove('dock-ready');
    const flicked = performance.now() - lastMoveAt < 80 && Math.abs(vx) > 6;
    if (moved && Math.abs(pushX) > 28 && !pipWin) snapToDock(pushX < 0 ? 'left' : 'right'); // pushed past the screen edge: dock
    else if (moved) {
      if (settings.dock !== 'none') saveSettings({ dock: 'none' });
      snapToCorner(flicked ? (vx > 0 ? 'right' : 'left') : null);
    } else applyAnchor(settings.hudSide);
    wake(1200);
  }, { signal });

  header.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return;
    if (isMinimized && !settings.island) {
      isMinimized = false;
      saveSettings({ minimized: false });
      applyMinimized();
    } else {
      resetToDefault();
    }
  });

  let nearAt = 0;
  window.addEventListener('mousemove', (e) => {
    if (!settings.island || isDragging || e.timeStamp - nearAt < 60) return;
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
    gear.classList.remove('on');
  }

  window.addEventListener('mousedown', (e) => {
    if (settingsOpen && !e.composedPath().includes(hud)) closeSettings();
  }, { signal });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && settingsOpen) closeSettings();
  }, { signal });

  let wasCollapsed = null;
  function unfold() {
    [gear, ...bin.children].forEach((el, i) => el.animate(
      [{ opacity: 0, transform: 'translateY(-8px) scale(.96)' }, { opacity: 1, transform: 'none' }],
      { duration: 380, delay: i * 55, easing: SPRING, fill: 'backwards' }
    ));
  }

  function applyMinimized(instant) {
    const c = collapsed();
    if (wasCollapsed === true && !c && !reduceMotion) { unfold(); inhale(); }
    wasCollapsed = c;
    if (c && settingsOpen) closeSettings();
    if (c) closeRadial();
    hud.classList.toggle('min', c);
    hud.classList.toggle('island', settings.island);
    syncOrb();
    setIcon(min, isMinimized ? 'plus' : 'minus');
    if (!reduceMotion && !settings.island) min.firstElementChild.animate([{ transform: 'rotate(-90deg)' }, { transform: 'none' }], { duration: 200, easing: 'ease-out' });
    min.dataset.tip = min.ariaLabel = isMinimized ? 'Expand' : 'Minimize';
    header.dataset.tip = !c
      ? 'Drag to move · double-click to reset position'
      : settings.island
        ? 'Hover to open · right-click: start/stop · middle-click: Auto-Ready'
        : 'Double-click to expand · right-click: start/stop · middle-click: Auto-Ready';
    fitWidth(instant);
  }

  let islandTimer = null;
  function needsAttention() {
    return (!isBotEnabled && !!pauseReason && Date.now() - pauseAt < 5000) || currentStatus.text === 'READY UP (MANUAL)';
  }
  function islandSync() {
    clearTimeout(islandTimer);
    if (!settings.island || pipWin) return;
    const hold = hovering || near || isDragging || settingsOpen || radialOpen || needsAttention() || hud.matches(':has(:focus-visible)');
    if (hold === islandAwake) return;
    islandTimer = setTimeout(() => { islandAwake = hold; applyMinimized(); }, hold ? 90 : 1500);
  }

  min.addEventListener('click', (e) => {
    e.stopPropagation();
    isMinimized = !isMinimized;
    saveSettings({ minimized: isMinimized });
    applyMinimized();
  });

  const row = h('div', 'row');

  const toggleBtn = h('button', 'go', { tip: 'Start / stop the bot (Alt+Q)' });
  const toggleLabel = h('span', 'glabel');
  toggleBtn.appendChild(toggleLabel);
  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const next = !isBotEnabled;
    toggleBot();
    if (reduceMotion) return;
    const r = toggleBtn.getBoundingClientRect();
    const k = r.width / toggleBtn.offsetWidth || 1;
    const x = e.detail ? (e.clientX - r.left) / k : toggleBtn.offsetWidth / 2;
    const y = e.detail ? (e.clientY - r.top) / k : toggleBtn.offsetHeight / 2;
    const fill = h('span');
    css(fill, { position: 'absolute', inset: '0', pointerEvents: 'none', background: next ? '#dc2626' : '#16a34a' });
    toggleBtn.prepend(fill);
    toggleBtn.classList.toggle('stop', !isBotEnabled);
    fill.animate(
      [{ clipPath: `circle(0px at ${x}px ${y}px)` }, { clipPath: `circle(${toggleBtn.offsetWidth}px at ${x}px ${y}px)` }],
      { duration: 380, easing: 'ease-out' }
    ).onfinish = () => { fill.remove(); toggleBtn.classList.toggle('stop', isBotEnabled); };
  });

  const bodyTimer = h('span', 'num timer', {
    hidden: true,
    tip: 'The bot stops itself if it cannot get into the queue before this runs out'
  });

  const readyChip = h('button', 'chip', { textContent: 'AUTO-READY' });
  readyChip.setAttribute('role', 'switch');
  function toggleAutoReady(flash) {
    isAutoReadyEnabled = !isAutoReadyEnabled;
    saveSettings({ autoReady: isAutoReadyEnabled });
    renderReadyState();
    refreshRadial();
    if (flash) flashTip(ring, `Auto-Ready ${isAutoReadyEnabled ? 'ON' : 'OFF'}`);
  }
  readyChip.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleAutoReady(false);
  });

  row.append(toggleBtn, bodyTimer, readyChip);

  toggleBtn.addEventListener('pointermove', (e) => {
    if (reduceMotion) return;
    const r = toggleBtn.getBoundingClientRect();
    const dx = ((e.clientX - r.left) / r.width - 0.5) * 8;
    const dy = ((e.clientY - r.top) / r.height - 0.5) * 8;
    toggleBtn.style.translate = `${dx.toFixed(1)}px ${dy.toFixed(1)}px`;
    toggleLabel.style.translate = `${(-dx * 0.7).toFixed(1)}px ${(-dy * 0.7).toFixed(1)}px`;
  });
  toggleBtn.addEventListener('pointerleave', () => { toggleBtn.style.translate = ''; toggleLabel.style.translate = ''; });
  [toggleBtn, readyChip, gear, min].forEach(addRipple);

  // Magnetic icon buttons (gear, minimize)
  [gear, min].forEach((b) => {
    b.addEventListener('pointermove', (e) => {
      if (reduceMotion) return;
      const r = b.getBoundingClientRect();
      b.style.translate = `${(((e.clientX - r.left) / r.width - 0.5) * 4).toFixed(1)}px ${(((e.clientY - r.top) / r.height - 0.5) * 4).toFixed(1)}px`;
    });
    b.addEventListener('pointerleave', () => { b.style.translate = ''; });
  });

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

  // Queue orbit: one bright tick circles the ring while IN QUEUE
  let orbit = null;
  let orbitI = 0;
  let wave = null;
  let waveI = 0;
  signal.addEventListener('abort', () => { clearInterval(orbit); clearInterval(wave); });
  function syncOrbit() {
    const on = currentStatus.text === 'IN QUEUE' && !reduceMotion && settings.layout !== 'core';
    if (on && !orbit) {
      orbit = setInterval(() => {
        ticks[orbitI % TICKS].classList.remove('hot');
        orbitI++;
        ticks[orbitI % TICKS].classList.add('hot');
      }, 110);
    } else if (!on && orbit) {
      clearInterval(orbit);
      orbit = null;
      ticks.forEach((t) => t.classList.remove('hot'));
    }

    // STANDBY: a dim wave rolls around the ring every few seconds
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
      if (eye === 'radar' || eye === 'sleep') pupilGroup.style.transform = '';
      eyeX = eyeY = 0;
    }
    syncAmbient();
    syncOrbit();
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
      wake(3000);
    }
    if (!traceRaf) drawTrace();
    islandSync();
  }

  let wasOn = false;
  renderToggleState = function () {
    if (isBotEnabled && !wasOn) bootUp();
    else if (!isBotEnabled && wasOn) sweep('#f87171', true);
    wasOn = isBotEnabled;
    setRoll(toggleLabel, isBotEnabled ? 'STOP' : 'START');
    toggleBtn.classList.toggle('stop', isBotEnabled);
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

    bodyTimer.hidden = !text;
    if (text) setRoll(bodyTimer, text); else bodyTimer._t = null;
    setRoll(hdrTimer, text || `${clickIntervalMs}ms`);
    if (hud.classList.contains('min')) fitWidth();
    const hot = urgent ? '#ef4444' : '#eab308';
    bodyTimer.style.color = hot;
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

  const fadeSeg = makeRow('FADE', 'How much the HUD dims when idle',
    [{ value: 'off', text: 'Off', tip: 'Never dim' }, { value: 'dim', text: 'Dim', tip: 'Dim to 40%' }, { value: 'faint', text: 'Faint', tip: 'Dim to 25%' }],
    (v) => {
      saveSettings({ fadeLevel: v });
      fadeSeg.setActive(v);
      wake();
    },
    DEFAULTS.fadeLevel
  );

  const islandSeg = makeRow('ISLAND', 'Idle pill that opens on hover or when it needs you',
    [{ value: true, text: 'On' }, { value: false, text: 'Off' }],
    (v) => {
      saveSettings({ island: v });
      islandAwake = true;
      applyMinimized();
      islandSeg.setActive(v);
      islandSync();
    },
    DEFAULTS.island
  );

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
    [{ value: 'glass', text: 'Glass', tip: 'Frosted glass' }, { value: 'carbon', text: 'Carbon', tip: 'Solid carbon weave' }, { value: 'neon', text: 'Neon', tip: 'Clear body, glowing outline' }, { value: 'liquid', text: 'Liquid', tip: 'Near-clear glass, bright rim' }, { value: 'holo', text: 'Holo', tip: 'Cyan hologram: scanlines, no blur' }],
    (v, from) => {
      saveSettings({ skin: v });
      skinReveal(from);
      skinSeg.setActive(v);
    },
    DEFAULTS.skin
  );
  skinSeg.row.classList.add('stack');

  const layoutSeg = makeRow('LAYOUT', 'Card, or Core: the ring becomes the whole HUD',
    [{ value: 'card', text: 'Card' }, { value: 'core', text: 'Core' }],
    (v) => {
      saveSettings({ layout: v });
      applyLayout();
      layoutSeg.setActive(v);
      islandSync();
    },
    DEFAULTS.layout
  );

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
  const allRows = [sizeSeg, speedSeg, timeoutSeg, fadeSeg, islandSeg, skinSeg, layoutSeg, effectsSeg, ambientSeg];

  // --- Radial quick settings around the eye (core layout): right-click or long-press the eye ---
  const SKIN_NAMES = { glass: 'Glass', carbon: 'Carbon', neon: 'Neon', liquid: 'Liquid', holo: 'Holo' };
  const nextOf = (list, cur) => list[(list.indexOf(cur) + 1) % list.length];
  const RADIAL = [
    { icon: 'zap', run: () => updateActiveSpeed(nextOf([250, 350, 500], clickIntervalMs)), toast: () => `Speed: ${clickIntervalMs}ms`, tip: () => `Speed: ${clickIntervalMs}ms \u00b7 click to change` },
    { icon: 'drop', run: (b) => skinSeg.pick(nextOf(SKINS, settings.skin), b), toast: () => `Skin: ${SKIN_NAMES[settings.skin]}`, tip: () => `Skin: ${SKIN_NAMES[settings.skin]} \u00b7 click to change` },
    { icon: 'size', run: () => sizeSeg.pick(nextOf(['S', 'M', 'L'], settings.size)), toast: () => `Size: ${settings.size}`, tip: () => `Size: ${settings.size} \u00b7 click to change` },
    { icon: 'spark', run: () => effectsSeg.pick(settings.effects === 'lite' ? 'full' : 'lite'), toast: () => `Effects: ${settings.effects === 'lite' ? 'Lite' : 'Full'}`, tip: () => `Effects: ${settings.effects === 'lite' ? 'Lite' : 'Full'} \u00b7 click to switch` },
    { icon: 'gear', run: (b) => { toggleSettings(b); closeRadial(); }, tip: () => 'All settings' },
  ];
  const RADIAL_ANGLES = [-150, -30, 30, 90, 150]; // symmetric, and nothing straight up where the timer sits
  radBtns = RADIAL.map((it, i) => {
    const b = h('button', 'rb');
    b.innerHTML = svgIcon(ICONS[it.icon]);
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
      const st = it.state && it.state();
      b.classList.toggle('on', st === 'on');
      b.classList.toggle('off', st === 'off');
      if (tipTarget === b) showTip(b);
    });
  }

  function openRadial() {
    if (radialOpen || settings.layout !== 'core' || collapsed() || pipWin) return;
    radialOpen = true;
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

  // Pop-out: float the live HUD in an always-on-top Document Picture-in-Picture window
  async function popOut() {
    const dpip = window.documentPictureInPicture;
    if (!dpip) return;
    if (pipWin) { pipWin.close(); return; }
    let w;
    try {
      const core = settings.layout === 'core';
      w = await dpip.requestWindow({ width: 262, height: core ? 225 : 152 });
    } catch (err) {
      console.warn('[AutoQueue] Pop-out unavailable:', err.message);
      return;
    }
    pipWin = w;
    w.document.documentElement.style.background = '#0d1117';
    w.document.body.style.cssText = 'margin:0;background:#0d1117;overflow:hidden';
    closeSettings();
    closeRadial();
    hud.classList.add('pip');
    syncAmbient();
    w.document.body.append(host);
    w.addEventListener('keydown', hotkey);
    applyMinimized(true);
    w.addEventListener('pagehide', () => {
      if (pipWin !== w) return;
      pipWin = null;
      hud.classList.remove('pip');
      document.body.appendChild(host);
      syncAmbient();
      applyMinimized(true);
      applyAnchor(settings.hudSide);
      islandSync();
      wake(2500);
    });
  }

  const popSeg = window.documentPictureInPicture
    ? makeAction('POP-OUT', 'Float the HUD in an always-on-top window over your game or desktop', 'pop', popOut)
    : null;

  const resetSeg = makeAction('RESET', 'Restore size, speed, timeout, toggles, skin, layout and position to defaults', '', () => {
    const patch = {};
    ['autoReady', 'delay', 'size', 'minimized', 'hudSide', 'joinTimeoutMin', 'fadeLevel', 'island', 'skin', 'layout', 'effects', 'ambient', 'dock', 'dockBottom']
      .forEach((k) => { patch[k] = DEFAULTS[k]; });
    saveSettings(patch);
    isAutoReadyEnabled = settings.autoReady;
    clickIntervalMs = settings.delay;
    isMinimized = settings.minimized;
    islandAwake = true;
    refresh();
  });

  allRows.forEach((t) => pin.appendChild(t.row));
  const acts = h('div', 'acts');
  [popSeg, resetSeg].filter(Boolean).forEach((t) => acts.appendChild(t.row));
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
    paintSettings();
    gear.classList.toggle('on', settingsOpen);
    if (settingsOpen) requestAnimationFrame(() => allRows.forEach((t) => t.refit()));
    if (settingsOpen && !reduceMotion) {
      const k = hud.getBoundingClientRect().width / hud.offsetWidth || 1;
      const g = (from || gear).getBoundingClientRect();
      const p = panel.getBoundingClientRect();
      const gx = (g.left + g.width / 2 - p.left) / k, gy = (g.top + g.height / 2 - p.top) / k;
      const R = coverRadius(gx, gy, panel.offsetWidth, 11 + pin.scrollHeight); // panel's final size, so the circle always ends fully open
      const at = `${gx}px ${gy}px`;
      panel.animate([{ clipPath: `circle(0px at ${at})` }, { clipPath: `circle(${R}px at ${at})` }], { duration: 420, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  }
  gear.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSettings(gear);
  });

  // --- Assemble ---
  bin.append(row, panel);
  const inner = h('div', 'inner');
  inner.append(header, body, h('div', 'edge'), trace);
  hud.append(inner);

  // Apply saved state, then dock to corner
  applyLayout();
  applyMinimized();
  applySize();
  applySkin();
  applyAnchor(settings.hudSide);
  document.body.appendChild(host);

  renderReadyState();
  sizeSeg.setActive(settings.size);
  paintTimeout(settings.joinTimeoutMin);
  fadeSeg.setActive(settings.fadeLevel);
  islandSeg.setActive(settings.island);
  skinSeg.setActive(settings.skin);
  layoutSeg.setActive(settings.layout);
  effectsSeg.setActive(settings.effects);
  ambientSeg.setActive(settings.ambient);
  updateActiveSpeed(clickIntervalMs, false);
  renderToggleState();
  fitWidth(true);
  refreshRadial();
  syncAmbient();

  function refresh() {
    applyLayout();
    applyMinimized();
    applySize();
    applySkin();
    if (!isDragging && !pipWin) applyAnchor(settings.hudSide);
    renderReadyState();
    sizeSeg.setActive(settings.size);
    paintTimeout(settings.joinTimeoutMin);
    updateActiveSpeed(clickIntervalMs, false);
    fadeSeg.setActive(settings.fadeLevel);
    islandSeg.setActive(settings.island);
    skinSeg.setActive(settings.skin);
    layoutSeg.setActive(settings.layout);
  effectsSeg.setActive(settings.effects);
  ambientSeg.setActive(settings.ambient);
    refreshRadial();
    syncAmbient();
    islandSync();
    wake(3000);
  }
  function sleep() {
    if (settings.island) islandSync();
    else if (autoOpened && !isBotEnabled) {
      autoOpened = false;
      isMinimized = true;
      saveSettings({ minimized: true });
      applyMinimized();
    }
  }
  hudApi = { renderStatus, renderTimer, refresh, shake, blip, sleep };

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
    if (isDragging || document.hidden || pipWin || !hud.isConnected) return;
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

    // Big fixed panels hugging a screen edge (e.g. the missions / alerts drawer): slide out of their way
    const cw = document.documentElement.clientWidth, ch = document.documentElement.clientHeight;
    let pl = 0, pr = 0;
    for (const [x, rightEdge] of [[cw - 6, true], [6, false]]) {
      for (const y of [ch * 0.3, ch * 0.7]) {
        for (const el of document.elementsFromPoint(x, y)) {
          if (el === host || el === document.documentElement || el === document.body) continue;
          let n = el;
          while (n && n !== document.body && getComputedStyle(n).position !== 'fixed') n = n.parentElement;
          if (!n || n === document.body) continue;
          const b = n.getBoundingClientRect();
          if (b.height < ch * 0.6 || b.width < 140 || b.width > cw * 0.7) continue;
          if (rightEdge && b.right >= cw - 6) pr = Math.max(pr, Math.round(cw - b.left));
          if (!rightEdge && b.left <= 6) pl = Math.max(pl, Math.round(b.right));
        }
      }
    }
    if (Math.abs(next - lift) > 1 || Math.abs(pl - panelL) > 1 || Math.abs(pr - panelR) > 1) {
      lift = next;
      panelL = pl;
      panelR = pr;
      applyAnchor(settings.hudSide);
    }
  }

  // Re-check soon after clicks / transitions (that is when site panels open), not only on the timer
  let avoidTimer = null, lastAvoid = 0;
  const scheduleAvoid = () => {
    if (avoidTimer) return; // one pending check at a time, at most ~3 per second
    avoidTimer = setTimeout(() => { avoidTimer = null; avoidSiteUI(); }, Math.max(160, 350 - (Date.now() - lastAvoid)));
  };
  document.addEventListener('click', scheduleAvoid, { capture: true, signal });
  document.addEventListener('transitionend', scheduleAvoid, { capture: true, signal });
  const siteTimer = setInterval(avoidSiteUI, 900);
  signal.addEventListener('abort', () => clearInterval(siteTimer));
  window.addEventListener('resize', avoidSiteUI, { signal });
  avoidSiteUI();

  wake(3000);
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
