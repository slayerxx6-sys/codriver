/* Chibi co-driver (TEST feature).
   Reacts to what the app is already showing: turns, corners, braking, speeding, arriving, rerouting, Evade, parked.
   It only reads the screen; it doesn't change navigation. To remove it completely:
   delete this file, the chibi/ folder, and the <script src="chibi.js"> line in index.html. */
(() => {
'use strict';
const KEY = 'cd_chibi', on = () => { try { return localStorage.getItem(KEY) !== '0'; } catch (e) { return true; } };
const POSES = ['idle', 'right', 'straight', 'uturn', 'corner', 'brake', 'sharp', 'speeding', 'arrived', 'thinking', 'resting', 'serious'];
POSES.forEach(p => { const i = new Image(); i.src = 'chibi/' + p + '.webp'; }); // preload so changes are instant

const css = `
#chibi{position:fixed;left:2px;bottom:calc(150px + env(safe-area-inset-bottom));z-index:455;width:118px;height:128px;pointer-events:auto;display:none;
  filter:drop-shadow(0 0 1.5px rgba(200,225,255,.9)) drop-shadow(0 0 6px rgba(96,165,250,.45)) drop-shadow(0 6px 8px rgba(0,0,0,.55))}
body.nav #chibi{bottom:calc(132px + env(safe-area-inset-bottom))}
#chibi.on{display:block}
#chibi .cw{position:absolute;inset:0;transform-origin:50% 100%}
#chibi img{position:absolute;left:50%;bottom:0;height:100%;width:auto;transform:translateX(-50%);transform-origin:50% 100%;user-select:none;-webkit-user-drag:none}
#chibi.flip img{transform:translateX(-50%) scaleX(-1)}
#chibi .pop{animation:cbPop .28s cubic-bezier(.3,1.6,.5,1)}
@keyframes cbPop{0%{transform:scale(.82)}100%{transform:scale(1)}}
#chibi.st-idle .cw,#chibi.st-straight .cw{animation:cbBob 2.6s ease-in-out infinite}
#chibi.st-right .cw{animation:cbLeanR 1.1s ease-in-out infinite}
#chibi.st-left .cw{animation:cbLeanL 1.1s ease-in-out infinite}
#chibi.st-uturn .cw{animation:cbSway 1.4s ease-in-out infinite}
#chibi.st-corner .cw{animation:cbBob 1s ease-in-out infinite}
#chibi.st-brake .cw{animation:cbShake .35s linear infinite}
#chibi.st-sharp .cw{animation:cbShake .18s linear infinite}
#chibi.st-speeding .cw{animation:cbWag .6s ease-in-out infinite}
#chibi.st-arrived .cw{animation:cbJump .7s cubic-bezier(.3,.7,.4,1) infinite}
#chibi.st-thinking .cw{animation:cbTilt 2s ease-in-out infinite}
#chibi.st-resting .cw{animation:cbBreathe 3.6s ease-in-out infinite}
#chibi.st-serious .cw{animation:cbPulse 1.6s ease-in-out infinite}
@keyframes cbBob{50%{transform:translateY(-5px)}}
@keyframes cbLeanR{0%,100%{transform:rotate(3deg) translateX(2px)}50%{transform:rotate(8deg) translateX(6px)}}
@keyframes cbLeanL{0%,100%{transform:rotate(-3deg) translateX(-2px)}50%{transform:rotate(-8deg) translateX(-6px)}}
@keyframes cbSway{0%,100%{transform:rotate(-6deg)}50%{transform:rotate(6deg)}}
@keyframes cbShake{0%,100%{transform:translateX(0)}25%{transform:translateX(-3px) rotate(-1.5deg)}75%{transform:translateX(3px) rotate(1.5deg)}}
@keyframes cbWag{0%,100%{transform:rotate(-3deg)}50%{transform:rotate(3deg)}}
@keyframes cbJump{0%,100%{transform:translateY(0) scale(1,1)}10%{transform:translateY(0) scale(1.06,.92)}45%{transform:translateY(-22px) scale(.97,1.04)}80%{transform:translateY(0) scale(1.04,.95)}}
@keyframes cbTilt{0%,100%{transform:rotate(-4deg)}50%{transform:rotate(4deg)}}
@keyframes cbBreathe{50%{transform:scale(1.025,.985)}}
@keyframes cbPulse{50%{transform:scale(1.05)}}
#chibi.tap .cw{animation:cbJump .6s cubic-bezier(.3,.7,.4,1) 1}
`;
const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
const box = document.createElement('div'); box.id = 'chibi'; box.setAttribute('aria-hidden', 'true');
box.innerHTML = '<div class="cw"><img alt="" draggable="false"></div>';
document.body.appendChild(box);
const img = box.querySelector('img'), cw = box.querySelector('.cw');

// settings switch, added to the existing settings sheet
const sheet = document.getElementById('profileSheet');
if (sheet) {
  const row = document.createElement('div'); row.className = 'row';
  row.innerHTML = '<label>Chibi co-driver<small>Test feature: reacts to turns, corners and braking</small></label><button class="toggle" id="tChibi" aria-label="Chibi co-driver"></button>';
  const after = document.getElementById('tCorner'); (after && after.closest('.row') ? after.closest('.row') : sheet.lastElementChild).insertAdjacentElement('afterend', row);
  const t = row.querySelector('#tChibi'), sync = () => t.classList.toggle('on', on());
  sync(); t.onclick = () => { try { localStorage.setItem(KEY, on() ? '0' : '1'); } catch (e) {} sync(); tick(true); };
}
box.onclick = () => { box.classList.remove('tap'); void box.offsetWidth; box.classList.add('tap'); setTimeout(() => box.classList.remove('tap'), 650); };

let evUntil = 0, evPose = '';
document.addEventListener('codriver', e => {
  if (e.detail === 'arrive') { evPose = 'arrived'; evUntil = Date.now() + 7000; }
  if (e.detail === 'reroute') { evPose = 'thinking'; evUntil = Date.now() + 3500; }
  tick(true);
});

const $ = id => document.getElementById(id), has = (id, c) => { const e = $(id); return !!e && e.classList.contains(c); };
let stillSince = 0;
function want() {
  const nav = document.body.classList.contains('nav');
  if (Date.now() < evUntil) return { p: evPose };
  const cornerOn = has('corner', 'on'), hot = has('corner', 'hot'), sev = +(($('corner') || {}).dataset || {}).sev;
  const braking = has('speed', 'corner');
  if (cornerOn && (sev <= 2) && (braking || hot)) return { p: 'sharp' };
  if (braking) return { p: 'brake' };
  if (cornerOn && (hot || sev <= 3)) return { p: 'corner' };
  if (has('speed', 'over')) return { p: 'speeding' };
  if (nav) {
    const top = $('top'), icon = top && top.dataset.icon, m = top ? +top.dataset.m : Infinity;
    if (icon && m < 250) {
      if (/right/.test(icon)) return { p: 'right' };
      if (/left/.test(icon)) return { p: 'right', flip: true, st: 'left' };
      if (icon === 'uturn' || icon === 'roundabout') return { p: 'uturn' };
      if (icon === 'arrive') return { p: 'straight' };
    }
  }
  const spd = parseInt(($('spd') || {}).textContent, 10) || 0;
  if (spd < 2) { if (!stillSince) stillSince = Date.now(); } else stillSince = 0;
  if (document.body.classList.contains('evade')) return { p: 'serious' };
  if (stillSince && Date.now() - stillSince > 15000) return { p: 'resting' };
  return { p: 'idle' };
}
let cur = '', since = 0;
function tick(force) {
  const show = on() && (!$('start') || $('start').classList.contains('off'));
  box.classList.toggle('on', show);
  if (!show) return;
  const w = want(), key = w.p + (w.flip ? '-L' : '');
  if (key === cur) return;
  if (!force && Date.now() - since < 1200 && !/sharp|brake|arrived/.test(w.p)) return; // don't flicker between poses
  cur = key; since = Date.now();
  img.src = 'chibi/' + w.p + '.webp';
  box.className = 'on st-' + (w.st || w.p) + (w.flip ? ' flip' : '');
  img.classList.remove('pop'); void img.offsetWidth; img.classList.add('pop');
}
setInterval(tick, 300); tick(true);
})();
