// --- Config ---
const SIZE_SCALE = { S: 0.85, M: 1, L: 1.2 };
const FADE_OPACITY = { off: 1, dim: 0.4, faint: 0.25 };

const DEFAULTS = {
  enabled: false,     // bot on/off, persisted across refreshes
  joinTimeoutMin: 5,  // stop the bot if it can't get into the queue in this many minutes (0 = off)
  fadeLevel: 'dim',   // HUD opacity when idle: 'off' | 'dim' | 'faint'
  autoReady: false,
  delay: 350,
  size: 'S',
  minimized: false,
  hudSide: 'right',   // which bottom corner the HUD is docked to: 'left' | 'right'
  island: true,       // idle = small pill; opens on hover or when it needs you
  skin: 'glass',      // HUD look: 'glass' | 'carbon' | 'neon'
};

const BASE_TRANSITION = 'opacity 0.3s ease, box-shadow 0.3s ease, width 0.4s cubic-bezier(.34,1.3,.64,1), filter 0.3s ease, bottom 0.2s ease, border-color 0.3s ease, scale 0.15s ease, rotate 0.3s cubic-bezier(.34,1.56,.64,1), transform 0.35s cubic-bezier(.34,1.56,.64,1), border-radius 0.3s ease, backdrop-filter 0.3s ease';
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
let pauseReason = null;   // why the bot auto-paused (shown in the banner)
let pauseTone = '#ef4444'; // banner tint for the current pause reason
let pauseAt = 0;          // when the bot last auto-paused
let autoOpened = false;   // true if the auto-pause expanded a minimized HUD

let currentStatus = { text: 'PAUSED', color: '#ef4444' };

let renderToggleState = null;
let hudApi = null;
let hudAbort = null;
let islandAwake = false;  // island mode: true while the HUD is open (hover, settings, needs attention)

// True when the HUD should show as the small pill
function collapsed() {
  return settings.island ? !islandAwake : isMinimized;
}

const CLICKABLE = 'button, div[role="button"], a';
const BAN_PHRASE = 'banned from playing in queues';

// Dock insets: the right side has site UI (toolbar, + button), so leave extra room
const DOCK_PAD = { left: 24, right: 90, bottom: 24 };

// Banner text for each auto-pause
const PAUSE_REASONS = {
  'BANNED (PAUSED)': 'The site says you are banned from queues.',
  'LEFT QUEUE (PAUSED)': 'You left the queue.',
  'JOIN TIMEOUT (PAUSED)': 'Could not get into a queue in time.'
};

// Banner tint for each auto-pause
const PAUSE_TONES = {
  'BANNED (PAUSED)': '#ef4444',
  'LEFT QUEUE (PAUSED)': '#f59e0b',
  'JOIN TIMEOUT (PAUSED)': '#fb923c'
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
const svgIcon = (inner) => `<svg viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;

// Film grain: tiny tiled SVG noise (percent-encoded data URI)
const GRAIN = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.8' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 .1 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")`;

// HUD stylesheet (lives inside the Shadow DOM, so site CSS can't touch it and vice versa)
const HUD_CSS = `
*{box-sizing:border-box}
[hidden]{display:none!important}
button{font:inherit;color:inherit;background:none;border:none;padding:0;cursor:pointer;
  transition:transform .35s cubic-bezier(.34,1.8,.5,1),translate .15s ease,background-color .15s ease,border-color .15s ease,color .15s ease,filter .15s ease,box-shadow .15s ease}
button:active{transform:scale(.94);transition-duration:.08s}
button:focus-visible{outline:2px solid var(--tone);outline-offset:2px}
.num{font-variant-numeric:tabular-nums;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:800;font-size:11px}

.hud{--tone:#ef4444;--hl:rgba(255,255,255,.12);--r:12px;position:fixed;z-index:9999999;width:250px;overflow:hidden;
  background:${GRAIN},linear-gradient(180deg,rgba(255,255,255,.05),rgba(255,255,255,0) 45%),rgba(13,17,23,.95);backdrop-filter:blur(12px) saturate(1.5);
  border:1px solid rgba(255,255,255,.1);border-radius:var(--r);
  box-shadow:inset 0 1px 0 var(--hl),0 2px 6px rgba(0,0,0,.35),var(--sx,0px) 12px 32px rgba(0,0,0,.6);
  font:12px Inter,-apple-system,system-ui,sans-serif;color:#e2e8f0;user-select:none;
  transition:${BASE_TRANSITION}}

.hud.off{filter:saturate(.5)}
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
.edge::before{content:'';position:absolute;inset:-200%;background:conic-gradient(transparent 0 65%,var(--tone))}
.hud.busy .edge{opacity:1}
.hud.busy .edge::before{animation:aq-spin 2.4s linear infinite}
@keyframes aq-spin{to{transform:rotate(360deg)}}

/* lifted while dragging */
.hud.drag{scale:1.03;box-shadow:inset 0 1px 0 var(--hl),0 4px 10px rgba(0,0,0,.4),var(--sx,0px) 22px 48px rgba(0,0,0,.7)}

/* header: ring + status + (minimized extras) + gear + minimize */
.hdr{display:flex;align-items:center;gap:6px;padding:6px 10px 6px 12px;cursor:grab;
  background-color:color-mix(in srgb,var(--tone) 9%,rgba(255,255,255,.04));border-bottom:1px solid rgba(255,255,255,.08);
  transition:border-color .28s ease,background-color .3s ease}
.min .hdr{border-bottom-color:transparent}
.ring{display:flex;flex-shrink:0;width:28px;height:28px}
.ring svg{width:100%;height:100%;overflow:visible}
.tick{stroke:rgba(255,255,255,.14);stroke-width:2.6;stroke-linecap:round;transition:stroke .25s ease,filter .25s ease}
.tick.lit{filter:drop-shadow(0 0 3px var(--rc,#38bdf8))}
.halo{fill:none;stroke:var(--tone);stroke-width:1;opacity:.3;transition:stroke .3s ease}
.dot{fill:var(--tone);filter:drop-shadow(0 0 4px var(--tone));transform-box:fill-box;transform-origin:center;transition:fill .3s ease,filter .3s ease}
.ping{fill:none;stroke:var(--tone);stroke-width:1.5;opacity:0;transform-box:fill-box;transform-origin:center}
.status{flex:1;min-width:0;display:flex;align-items:center;gap:6px}
.min .status{flex:0 0 auto}
.stext{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font:800 11px ui-monospace,SFMono-Regular,Menlo,monospace;text-transform:uppercase;letter-spacing:.12em;color:var(--tone);transition:color .3s ease,text-shadow .3s ease}
.hud.run .stext{text-shadow:0 0 8px color-mix(in srgb,var(--tone) 60%,transparent)}
.hx{display:none}
.min .hx{display:inline-block}
.hx.num{min-width:38px;text-align:right}
.tag{flex-shrink:0;font-size:10px;font-weight:800;padding:1px 5px;border-radius:4px;
  color:#4ade80;background:rgba(34,197,94,.2);border:1px solid rgba(34,197,94,.4)}
.ibtn{position:relative;overflow:hidden;display:flex;align-items:center;justify-content:center;width:24px;height:24px;flex-shrink:0;
  border-radius:6px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);color:#f1f5f9;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.14),inset 0 -1px 0 rgba(0,0,0,.3)}
.ibtn:active,.chip:active,.resume:active,.reset:active{box-shadow:inset 0 2px 4px rgba(0,0,0,.45)}
.ibtn:hover,.ibtn.on{background:rgba(56,189,248,.25);border-color:#38bdf8;color:#38bdf8}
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
.body{width:248px;display:flex;flex-direction:column;gap:10px;padding:10px 12px;overflow:hidden;max-height:700px;
  transition:max-height .28s ease,opacity .2s ease,padding .28s ease,visibility .28s}
.min .body{max-height:0;opacity:0;visibility:hidden;padding-top:0;padding-bottom:0}
.row{display:flex;align-items:stretch;gap:6px}
.go{--glow:rgba(34,197,94,.5);--bevel:inset 0 1px 0 rgba(255,255,255,.28),inset 0 -2px 0 rgba(0,0,0,.25);position:relative;overflow:hidden;flex:1;padding:9px 0;font-size:12px;font-weight:800;letter-spacing:.8px;color:#fff;
  background:#16a34a;border-radius:8px;box-shadow:var(--bevel);
  transition:transform .35s cubic-bezier(.34,1.8,.5,1),filter .15s ease,box-shadow .2s ease,translate .15s ease}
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
.bwrap{display:grid;grid-template-rows:0fr;margin-bottom:-10px;opacity:0;visibility:hidden;
  transition:grid-template-rows .25s ease,margin .25s ease,opacity .2s ease,visibility .25s}
.bwrap.show{grid-template-rows:1fr;margin-bottom:0;opacity:1;visibility:visible}
.banner{min-height:0;overflow:hidden;display:flex;align-items:center;justify-content:space-between;gap:8px;
  font-size:11px;font-weight:600;line-height:1.3;color:#fca5a5}
.resume{position:relative;overflow:hidden;flex-shrink:0;padding:4px 8px;font-size:11px;font-weight:800;letter-spacing:.5px;border-radius:4px;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.18),inset 0 -1px 0 rgba(0,0,0,.25);
  color:#4ade80;background:rgba(34,197,94,.2);border:1px solid rgba(34,197,94,.4)}

/* settings panel */
.panel{display:flex;flex-direction:column;gap:8px;overflow:hidden;
  max-height:0;opacity:0;visibility:hidden;padding-top:0;margin-top:-10px;
  border-top:0 solid rgba(255,255,255,.08);
  transition:max-height .25s ease,opacity .2s ease,padding .25s ease,margin .25s ease,border-width .25s ease,visibility .25s}
.panel.open{max-height:320px;opacity:1;visibility:visible;padding-top:10px;margin-top:0;border-top-width:1px}
.panel.open>*{animation:aq-in .25s ease backwards}
.panel.open>:nth-child(2){animation-delay:.04s}
.panel.open>:nth-child(3){animation-delay:.08s}
.panel.open>:nth-child(4){animation-delay:.12s}
.panel.open>:nth-child(5){animation-delay:.16s}
.panel.open>:nth-child(6){animation-delay:.2s}
.panel.open>:nth-child(7){animation-delay:.24s}
@keyframes aq-in{from{opacity:0;transform:translateY(-4px)}}
.srow{display:flex;align-items:center;gap:8px}
.slabel{flex-shrink:0;width:52px;font-size:10px;font-weight:800;letter-spacing:.5px;color:#cbd5e1}
.seg{position:relative;flex:1;display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:2px;padding:2px;
  background:rgba(0,0,0,.35);border:1px solid rgba(255,255,255,.08);border-radius:8px}
.seg button{position:relative;z-index:1;padding:5px 0;font-size:11px;font-weight:600;letter-spacing:.2px;color:#b6c2d3;border-radius:6px}
.seg button:hover{color:#fff}
.seg button.on{color:#fff;font-weight:800}
.thumb{position:absolute;top:2px;bottom:2px;left:0;width:0;border-radius:6px;pointer-events:none;
  background:rgba(56,189,248,.22);box-shadow:0 1px 4px rgba(0,0,0,.4),inset 0 0 0 1px rgba(56,189,248,.5);
  transition:transform .2s ease,width .2s ease}
.reset{width:100%;padding:6px 0;font-size:11px;font-weight:800;letter-spacing:.5px;color:#cbd5e1;
  border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);border-radius:6px;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.14),inset 0 -1px 0 rgba(0,0,0,.3)}
.reset:hover{border-color:#ef4444;color:#ef4444}

.tip{position:fixed;left:0;top:0;z-index:10000000;max-width:220px;padding:5px 8px;border-radius:6px;
  background:#0b1220;border:1px solid rgba(255,255,255,.15);box-shadow:0 4px 14px rgba(0,0,0,.6);
  color:#e2e8f0;font:600 11px/1.35 Inter,-apple-system,system-ui,sans-serif;
  pointer-events:none;opacity:0;visibility:hidden;transform:scale(.88);transform-origin:var(--ax,50%) 100%;
  transition:opacity .12s ease,transform .18s cubic-bezier(.34,1.56,.64,1)}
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

.inner{width:100%}

/* RESUME nudge while the pause banner is showing */
@keyframes aq-nudge{
  0%,100%{box-shadow:inset 0 1px 0 rgba(255,255,255,.18),inset 0 -1px 0 rgba(0,0,0,.25),0 0 0 0 rgba(34,197,94,.55)}
  60%{box-shadow:inset 0 1px 0 rgba(255,255,255,.18),inset 0 -1px 0 rgba(0,0,0,.25),0 0 0 6px rgba(34,197,94,0)}}
.bwrap.show .resume{animation:aq-nudge 1.6s ease-out infinite}

/* pill breathing glow while running */
@keyframes aq-glow{50%{box-shadow:inset 0 1px 0 var(--hl),0 2px 6px rgba(0,0,0,.35),var(--sx,0px) 12px 32px rgba(0,0,0,.6),0 0 16px color-mix(in srgb,var(--tone) 50%,transparent)}}
.hud.run.min:not([data-skin=neon]){animation:aq-glow 3s ease-in-out infinite}

/* round 4 */
.tick.hot{stroke:var(--tone);filter:drop-shadow(0 0 3px var(--tone))}
.tick.wave{stroke:color-mix(in srgb,var(--tone) 50%,transparent)}
.dot{stroke:var(--tone);stroke-width:0;transition:fill .3s ease,filter .3s ease,stroke-width .3s ease}
.hud:not(.run) .dot{fill:transparent;stroke-width:1.6;filter:none}
.gear:not(.on):hover svg{transform:rotate(30deg)}
.banner{color:var(--bt,#fca5a5);border-left:2px solid var(--bt,#ef4444);padding-left:8px}
.hud{--ac:#38bdf8}
.hud[data-skin=carbon]{--ac:#fbbf24}
.hud[data-skin=neon]{--ac:var(--tone)}
.ibtn:hover,.ibtn.on{background:color-mix(in srgb,var(--ac) 25%,transparent);border-color:var(--ac);color:var(--ac)}
.thumb{background:color-mix(in srgb,var(--ac) 22%,transparent);
  box-shadow:0 1px 4px rgba(0,0,0,.4),inset 0 0 0 1px color-mix(in srgb,var(--ac) 50%,transparent);
  transition:transform .2s ease,width .2s ease,background-color .2s ease,box-shadow .2s ease}
.risky .thumb{background:rgba(245,158,11,.25);box-shadow:0 1px 4px rgba(0,0,0,.4),inset 0 0 0 1px rgba(245,158,11,.6)}
.hud.min:not([data-skin=carbon]){--r:22px}

/* round 5 */
.halo{transform-box:fill-box;transform-origin:center;transition:stroke .3s ease,opacity .3s ease,transform .3s ease}
.hud:hover .halo{opacity:.7;transform:scale(1.25)}
.trace{filter:drop-shadow(0 0 3px var(--tone))}
.srow{margin:0 -4px;padding:0 4px;border-radius:6px;transition:background-color .15s ease}
.srow:hover{background:rgba(255,255,255,.04)}
.srow:hover .slabel{color:#fff}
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
@keyframes aq-float{50%{translate:0 -1.5px;box-shadow:inset 0 1px 0 var(--hl),0 2px 6px rgba(0,0,0,.35),var(--sx,0px) 12px 32px rgba(0,0,0,.6),0 0 14px color-mix(in srgb,var(--tone) 45%,transparent)}}
.hud.orb:not([data-skin=neon]){animation:aq-float 3.4s ease-in-out infinite}
.hud.orb[data-skin=neon]{animation:aq-bob 3.4s ease-in-out infinite}
.hud.orb.drag{animation:none}

@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}.edge{display:none}}
`;

const css = (el, styles) => Object.assign(el.style, styles);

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
      if (!['glass', 'carbon', 'neon'].includes(settings.skin)) settings.skin = 'glass';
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

// Neon runs brighter, carbon runs muted
function skinTone(c) {
  if (!/^#[0-9a-f]{6}$/i.test(c)) return c;
  if (settings.skin === 'neon') return mixHex(c, '#ffffff', 0.22);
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
  pauseReason = PAUSE_REASONS[reasonText] || null;
  pauseTone = PAUSE_TONES[reasonText] || '#ef4444';
  joinDeadline = null;
  if (typeof renderToggleState === 'function') renderToggleState();
  updateHUDStatus(reasonText || 'PAUSED', '#ef4444');
  if (hudApi) hudApi.shake();
  pauseAt = Date.now();
  if (isMinimized) { // expand so the reason banner and Resume button are visible
    isMinimized = false;
    autoOpened = true;
    saveSettings({ minimized: false });
    if (hudApi) hudApi.refresh();
  }
  // after 5s the HUD folds back down; the pill keeps showing the reason (hover to Resume)
  setTimeout(() => { if (hudApi) hudApi.sleep(); }, 5000);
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
  const root = host.attachShadow({ mode: 'open' });
  const hud = h('div', 'hud');
  const tipEl = h('div', 'tip');
  root.append(h('style', '', { textContent: HUD_CSS }), hud, tipEl);

  // --- Positioning ---
  let snapTimer = null;
  let isDragging = false;
  let lift = 0; // px the HUD is nudged up to clear site UI

  function applyAnchor(side) {
    css(hud, {
      top: 'auto',
      bottom: `${DOCK_PAD.bottom + lift}px`,
      left: side === 'left' ? `${DOCK_PAD.left}px` : 'auto',
      right: side === 'right' ? `${DOCK_PAD.right}px` : 'auto',
      transformOrigin: `bottom ${side}`
    });
    hud.style.setProperty('--sx', side === 'left' ? '8px' : '-8px');
  }

  function applySkin() {
    hud.dataset.skin = settings.skin;
    hud.style.setProperty('--tone', currentTone());
    fitWidth();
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
    const side = flick || (rect.left + rect.width / 2 < window.innerWidth / 2 ? 'left' : 'right');
    const targetLeft = side === 'left' ? DOCK_PAD.left : window.innerWidth - hud.offsetWidth * k - DOCK_PAD.right;
    const targetTop = window.innerHeight - hud.offsetHeight * k - DOCK_PAD.bottom;

    const spring = 'cubic-bezier(.34, 1.56, .64, 1)';
    hud.style.transition = `${BASE_TRANSITION}, left 0.35s ${spring}, top 0.35s ${spring}`;
    css(hud, { left: `${targetLeft}px`, top: `${targetTop}px`, right: 'auto', bottom: 'auto' });
    saveSettings({ hudSide: side });

    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => {
      hud.style.transition = '';
      if (!isDragging) {
        applyAnchor(settings.hudSide);
        if (!reduceMotion) hud.animate([{ scale: '1.07 0.88' }, { scale: '0.97 1.04', offset: 0.5 }, { scale: '1 1' }], { duration: 420, easing: 'ease-out' });
      }
    }, 380);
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

  function showTip(t) {
    clearTimeout(warmTimer);
    warm = true;
    css(tipEl, { left: '0px', top: '0px' });
    tipEl.textContent = t.dataset.tip;
    const r = t.getBoundingClientRect();
    const tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
    const left = Math.min(Math.max(8, r.left + r.width / 2 - tw / 2), window.innerWidth - tw - 8);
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
    if (hud.classList.contains('orb')) return 42; // ring 28 + padding 12 + border 2 = a perfect circle
    const kids = [...header.children].filter((c) => c.offsetWidth > 0);
    const w = kids.reduce((sum, c) => sum + c.offsetWidth, 0) + (kids.length - 1) * 6 + 24;
    return Math.max(110, Math.ceil(w));
  }

  function fitWidth(instant) {
    if (!hud.isConnected) return;
    if (instant) hud.style.transition = 'none';
    hud.style.width = collapsed() ? `${pillWidth()}px` : '';
    if (instant) { void hud.offsetWidth; hud.style.transition = ''; }
  }

  const setIcon = (btn, key) => { btn.innerHTML = svgIcon(ICONS[key]); };

  // Orb: paused + collapsed (and no pause banner waiting) = just the ring
  function syncOrb() {
    hud.classList.toggle('orb', collapsed() && !isBotEnabled && !pauseReason);
  }

  // --- Header: ring + status + minimized extras + gear + minimize ---
  const header = h('div', 'hdr', { tip: 'Drag to move, double-click to reset position' });

  const ring = h('span', 'ring', { tip: 'Bot state · double-click to start/stop' });
  ring.addEventListener('dblclick', (e) => { e.stopPropagation(); toggleBot(); });
  const tickMarks = Array.from({ length: TICKS }, (_, i) => `<line class="tick" x1="14" y1="1.5" x2="14" y2="4.5" transform="rotate(${i * (360 / TICKS)} 14 14)"/>`).join('');
  ring.innerHTML = `<svg viewBox="0 0 28 28" aria-hidden="true">${tickMarks}<circle class="halo" cx="14" cy="14" r="6.5"/><circle class="ping" cx="14" cy="14" r="4"/><circle class="dot" cx="14" cy="14" r="4"/></svg>`;
  const ticks = [...ring.querySelectorAll('.tick')];
  const pulseDot = ring.querySelector('.dot');
  const ringPing = ring.querySelector('.ping');

  const statusWrap = h('div', 'status');
  const statusIcon = makeStatusIcon(12);
  const statusText = h('span', 'stext');
  statusWrap.append(statusIcon.el, statusText);

  // Right-click the collapsed pill (or orb) to start/stop
  header.addEventListener('contextmenu', (e) => {
    if (!collapsed()) return;
    e.preventDefault();
    toggleBot();
  });

  const arTag = h('span', 'hx tag', { innerText: 'AUTO', tip: 'Auto-Ready is ON: the bot clicks Ready Up for you' });
  const hdrTimer = h('span', 'hx num');

  const gear = h('button', 'ibtn gear', { tip: 'Settings', ariaLabel: 'Settings' });
  setIcon(gear, 'gear');
  const min = h('button', 'ibtn mbtn');

  header.append(ring, statusWrap, arTag, hdrTimer, gear, min);

  // --- Dragging (starts after a 4px dead-zone so clicks never nudge the HUD) ---
  let moved = false;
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
    const flicked = performance.now() - lastMoveAt < 80 && Math.abs(vx) > 6;
    if (moved) snapToCorner(flicked ? (vx > 0 ? 'right' : 'left') : null);
    else applyAnchor(settings.hudSide);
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
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyQ') {
      e.preventDefault();
      toggleBot();
    }
  }, { signal });

  // --- Body ---
  const body = h('div', 'body');
  let settingsOpen = false;

  const panel = h('div', 'panel');
  let closingAnims = [];
  function paintSettings() {
    closingAnims.forEach((a) => a.cancel());
    closingAnims = [];
    if (!settingsOpen && panel.classList.contains('open') && !reduceMotion) {
      const kids = [...panel.children];
      closingAnims = kids.map((el, i) => {
        const a = el.animate(
          [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-4px)' }],
          { duration: 170, delay: (kids.length - 1 - i) * 30, easing: 'ease-in', fill: 'both' }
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
    [gear, ...body.children].forEach((el, i) => el.animate(
      [{ opacity: 0, transform: 'translateY(-8px) scale(.96)' }, { opacity: 1, transform: 'none' }],
      { duration: 320, delay: i * 55, easing: 'cubic-bezier(.34,1.56,.64,1)', fill: 'backwards' }
    ));
  }

  function applyMinimized(instant) {
    const c = collapsed();
    if (wasCollapsed === true && !c && !reduceMotion) { unfold(); inhale(); }
    wasCollapsed = c;
    if (c && settingsOpen) closeSettings();
    hud.classList.toggle('min', c);
    hud.classList.toggle('island', settings.island);
    syncOrb();
    setIcon(min, isMinimized ? 'plus' : 'minus');
    if (!reduceMotion && !settings.island) min.firstElementChild.animate([{ transform: 'rotate(-90deg)' }, { transform: 'none' }], { duration: 200, easing: 'ease-out' });
    min.dataset.tip = min.ariaLabel = isMinimized ? 'Expand' : 'Minimize';
    header.dataset.tip = !c
      ? 'Drag to move · double-click to reset position'
      : settings.island
        ? 'Hover to open · right-click to start/stop'
        : 'Double-click to expand · right-click to start/stop';
    fitWidth(instant);
  }

  let islandTimer = null;
  function needsAttention() {
    return (!isBotEnabled && !!pauseReason && Date.now() - pauseAt < 5000) || currentStatus.text === 'READY UP (MANUAL)';
  }
  function islandSync() {
    clearTimeout(islandTimer);
    if (!settings.island) return;
    const hold = hovering || near || isDragging || settingsOpen || needsAttention() || hud.matches(':has(:focus-visible)');
    if (hold === islandAwake) return;
    islandTimer = setTimeout(() => { islandAwake = hold; applyMinimized(); }, hold ? 90 : 1500);
  }

  min.addEventListener('click', (e) => {
    e.stopPropagation();
    isMinimized = !isMinimized;
    saveSettings({ minimized: isMinimized });
    applyMinimized();
  });

  const bwrap = h('div', 'bwrap');
  const banner = h('div', 'banner');
  const bannerText = h('span');
  const resumeBtn = h('button', 'resume', { innerText: 'RESUME' });
  resumeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleBot();
  });
  banner.append(bannerText, resumeBtn);
  bwrap.appendChild(banner);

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
  readyChip.addEventListener('click', (e) => {
    e.stopPropagation();
    isAutoReadyEnabled = !isAutoReadyEnabled;
    saveSettings({ autoReady: isAutoReadyEnabled });
    renderReadyState();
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
  [toggleBtn, readyChip, gear, min, resumeBtn].forEach(addRipple);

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
    if (isBotEnabled && !reduceMotion) {
      if (!pulseAnim) {
        pulseAnim = pulseDot.animate(
          [
            { transform: 'scale(1)', opacity: 1 },
            { transform: 'scale(1.4)', opacity: 0.55 },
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
    tctx.lineWidth = 1.2;
    tctx.lineJoin = 'round';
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
    if (isBotEnabled && !reduceMotion) {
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
    const on = currentStatus.text === 'IN QUEUE' && !reduceMotion;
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

  function renderStatus(flash) {
    if (currentStatus.text !== 'READY UP (MANUAL)') { manualSince = 0; slowReady = false; }
    else if (!manualSince) manualSince = Date.now();
    if (pulseAnim) pulseAnim.playbackRate = rate();
    const tone = currentTone();
    const label = PILL_LABELS[currentStatus.text] || currentStatus.text;
    hud.style.setProperty('--tone', tone);
    hud.classList.toggle('busy', /JOINING|IN QUEUE/.test(currentStatus.text));
    syncOrbit();
    statusText.innerText = label;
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
    bwrap.classList.toggle('show', !isBotEnabled && !!pauseReason);
    if (pauseReason) { bannerText.innerText = pauseReason; banner.style.setProperty('--bt', pauseTone); }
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
    if (slow !== slowReady) { slowReady = slow; hud.style.setProperty('--tone', currentTone()); }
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
    const hot = urgent ? '#ef4444' : '#eab308';
    bodyTimer.style.color = hot;
    hdrTimer.style.color = text ? hot : '#38bdf8';
  }

  // --- Settings panel ---
  function makeRow(label, tip, items, onPick, def) {
    const r = h('div', 'srow', { tip: `${tip} (double-click to reset)` });
    r.appendChild(h('span', 'slabel', { innerText: label }));
    const bar = h('div', 'seg');
    const thumb = h('span', 'thumb');
    bar.appendChild(thumb);
    const buttons = items.map(({ label: text, value, tip: t }) => {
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
    return {
      row: r,
      setActive(active) {
        buttons.forEach(({ b, value }) => {
          const on = value === active;
          b.classList.toggle('on', on);
          if (on) {
            thumb.style.width = `${b.offsetWidth}px`;
            thumb.style.transform = `translateX(${b.offsetLeft}px)`;
          }
        });
      }
    };
  }

  const sizeSeg = makeRow('SIZE', 'HUD size',
    [
      { label: 'S', value: 'S', tip: 'Small' },
      { label: 'M', value: 'M', tip: 'Medium' },
      { label: 'L', value: 'L', tip: 'Large' }
    ],
    (v) => {
      saveSettings({ size: v });
      applySize();
      sizeSeg.setActive(v);
    },
    DEFAULTS.size
  );

  const speedSeg = makeRow('SPEED', 'Minimum delay between Play clicks. Lower = faster.',
    [250, 350, 500].map((ms) => ({ label: `${ms}ms`, value: ms, tip: `Wait ${ms}ms between Play clicks` })),
    (ms) => updateActiveSpeed(ms),
    DEFAULTS.delay
  );

  const timeoutSeg = makeRow('TIMEOUT', 'Stop the bot if it cannot get into the queue in this time',
    [
      { label: '1m', value: 1 },
      { label: '2m', value: 2 },
      { label: '5m', value: 5 },
      { label: 'Off', value: 0 }
    ],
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
    [
      { label: 'Off', value: 'off', tip: 'Never dim' },
      { label: 'Dim', value: 'dim', tip: 'Dim to 40%' },
      { label: 'Faint', value: 'faint', tip: 'Dim to 25%' }
    ],
    (v) => {
      saveSettings({ fadeLevel: v });
      fadeSeg.setActive(v);
      wake();
    },
    DEFAULTS.fadeLevel
  );

  const islandSeg = makeRow('ISLAND', 'Idle pill that opens on hover or when it needs you',
    [{ label: 'On', value: true }, { label: 'Off', value: false }],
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
  function skinReveal() {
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
    const p = hud.getBoundingClientRect(), g = skinSeg.row.getBoundingClientRect();
    const at = `${(g.left + g.width / 2 - p.left) / k}px ${(g.top + g.height / 2 - p.top) / k}px`;
    after.animate([{ clipPath: `circle(0px at ${at})` }, { clipPath: `circle(420px at ${at})` }], { duration: 520, easing: 'ease-out' })
      .onfinish = () => { hud.style.background = ''; before.remove(); after.remove(); revealing = false; };
  }

  const skinSeg = makeRow('SKIN', 'HUD look',
    [
      { label: 'Glass', value: 'glass', tip: 'Frosted glass' },
      { label: 'Carbon', value: 'carbon', tip: 'Solid carbon weave, sharp corners' },
      { label: 'Neon', value: 'neon', tip: 'Clear body, glowing outline' }
    ],
    (v) => {
      hud.dataset.skin = settings.skin; // undo hover-preview so the reveal still plays
      saveSettings({ skin: v });
      skinReveal();
      skinSeg.setActive(v);
    },
    DEFAULTS.skin
  );

  // Hover a skin button to preview it; leaving reverts
  const SKINS = ['glass', 'carbon', 'neon'];
  const skinBar = skinSeg.row.querySelector('.seg');
  skinBar.addEventListener('mouseover', (e) => {
    const b = e.target.closest('button');
    if (b) hud.dataset.skin = SKINS[[...skinBar.querySelectorAll('button')].indexOf(b)];
  });
  skinBar.addEventListener('mouseleave', applySkin);

  const resetBtn = h('button', 'reset', {
    innerText: 'RESET SETTINGS',
    tip: 'Restore size, speed, timeout, toggles and position to defaults'
  });
  resetBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const patch = {};
    ['autoReady', 'delay', 'size', 'minimized', 'hudSide', 'joinTimeoutMin', 'fadeLevel', 'island', 'skin']
      .forEach((k) => { patch[k] = DEFAULTS[k]; });
    saveSettings(patch);
    isAutoReadyEnabled = settings.autoReady;
    clickIntervalMs = settings.delay;
    isMinimized = settings.minimized;
    islandAwake = true;
    refresh();
  });

  panel.append(sizeSeg.row, speedSeg.row, timeoutSeg.row, fadeSeg.row, islandSeg.row, skinSeg.row, resetBtn);

  function updateActiveSpeed(ms, persist = true) {
    clickIntervalMs = ms;
    if (persist) saveSettings({ delay: ms });
    speedSeg.setActive(ms);
    renderTimer(true);
  }

  gear.addEventListener('click', (e) => {
    e.stopPropagation();
    settingsOpen = !settingsOpen;
    paintSettings();
    gear.classList.toggle('on', settingsOpen);
    if (settingsOpen && !reduceMotion) {
      const k = hud.getBoundingClientRect().width / hud.offsetWidth || 1;
      const g = gear.getBoundingClientRect();
      const p = panel.getBoundingClientRect();
      const at = `${(g.left + g.width / 2 - p.left) / k}px ${(g.top + g.height / 2 - p.top) / k}px`;
      panel.animate([{ clipPath: `circle(0px at ${at})` }, { clipPath: `circle(420px at ${at})` }], { duration: 450, easing: 'ease-out' });
    }
  });

  // --- Assemble ---
  body.append(bwrap, row, panel);
  const inner = h('div', 'inner');
  inner.append(header, body, h('div', 'edge'), trace);
  hud.append(inner);

  // Apply saved state, then dock to corner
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
  updateActiveSpeed(clickIntervalMs, false);
  renderToggleState();
  fitWidth(true);

  function refresh() {
    applyMinimized();
    applySize();
    applySkin();
    if (!isDragging) applyAnchor(settings.hudSide);
    renderReadyState();
    sizeSeg.setActive(settings.size);
    paintTimeout(settings.joinTimeoutMin);
    updateActiveSpeed(clickIntervalMs, false);
    fadeSeg.setActive(settings.fadeLevel);
    islandSeg.setActive(settings.island);
    skinSeg.setActive(settings.skin);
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
  }
  const siteTimer = setInterval(avoidSiteUI, 1000);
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
function detectMatchPhase() {
  const text = (document.body ? document.body.innerText : '').toUpperCase();
  for (const [needle, label] of MATCH_PHASES) {
    if (text.includes(needle)) return label;
  }
  return 'IN MATCH';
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
      const phase = detectMatchPhase();
      updateHUDStatus(phase, phase === 'MATCH FINISHED' ? '#22c55e' : '#a78bfa');
    }
    return;
  }

  const pageText = document.body ? document.body.innerText : '';

  const bans = pageText.toLowerCase().split(BAN_PHRASE).length - 1;
  if (bans > banCount && isBotEnabled) pauseBot('BANNED (PAUSED)');
  banCount = bans;

  const leftQueue = pageText.includes('You have left the queue');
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
  const queueArea = document.querySelector('main, .queue-container, #root, #app') || document.body;
  if (queueArea.innerText.includes('Cancel Search')) {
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

function tick() {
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
      createControlPanel();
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
