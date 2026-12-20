/* Codriver app */
(() => {
'use strict';
const C = window.Core;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem('cd_' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('cd_' + k, JSON.stringify(v)); } catch (e) {} }
};
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;

/* ---------- settings ---------- */
const S = Object.assign({ voiceURI: '', voice: true, units: 'kmh', tol: 3, wake: true, tilt: true, car: '', fuel: 'petrol', route: 'fastest', noHwy: false, noToll: false, noFerry: false, corners: true, cstyle: 'normal', ahead: true, rec: true }, store.get('settings', {}));
const save = () => store.set('settings', S);

/* ---------- spoken guidance (plain, no companion) ---------- */
const VOICE = {
  start: (to, dur, d, pref) => `Starting the ${pref} route to ${to}. ${cap(dur)}, ${d}.`,
  turn: (ph, d, v, r) => ph === 'now' ? cap(v) + (r ? ` onto ${r}` : '') + '.' : `In ${d}, ${v}${r ? ' onto ' + r : ''}.`,
  arrive: () => `You have arrived.`,
  over: l => `Speed limit ${l}.`,
  reroute: () => `Recalculating.`
};
const P = () => VOICE;

/* ---------- map (MapLibre, tilted + heading-up) ---------- */
const BNE = [-27.4698, 153.0251];
const start0 = store.get('lastPos', BNE);
let map = null, mapReady = false, follow = true, meMarker = null, destMarker = null, pendingLine = null;
function initMap() {
  if (!window.maplibregl) { toast('Map couldn’t load, check your connection'); return; }
  try {
    map = new maplibregl.Map({ container: 'map', style: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
      center: [start0[1], start0[0]], zoom: 15, pitch: 0, attributionControl: false, maxPitch: 78, fadeDuration: 0, antialias: true,
      pixelRatio: Math.min(2, window.devicePixelRatio || 1) });
  } catch (e) { map = null; toast('This phone can’t draw the 3D map'); return; }
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-right');
  const tuck = () => document.querySelectorAll('.maplibregl-ctrl-attrib.maplibregl-compact-show').forEach(e => e.classList.remove('maplibregl-compact-show')); // start as a small (i)
  map.once('load', tuck); map.once('idle', tuck); setTimeout(tuck, 1500);
  let mapErr = false;
  map.on('error', () => { if (!mapReady && !mapErr) { mapErr = true; toast('Map couldn’t load, check your connection'); } });
  map.on('load', () => {
    tintMap();
    map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addSource('route-alt', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    const lay = { 'line-cap': 'round', 'line-join': 'round' }, w = (a, b) => ['interpolate', ['exponential', 1.5], ['zoom'], 10, a, 17, b, 20, b * 3];
    map.addSource('ahead', { type: 'geojson', lineMetrics: true, data: { type: 'FeatureCollection', features: [] } });
    const fade = o => ['interpolate', ['linear'], ['line-progress'], 0, 'rgba(96,165,250,0)', 0.025, `rgba(96,165,250,${o})`, 0.65, `rgba(96,165,250,${o * 0.55})`, 1, 'rgba(96,165,250,0)']; // fades in from behind the arrow, out far ahead
    map.addLayer({ id: 'road-ahead-glow', type: 'line', source: 'ahead', layout: lay, paint: { 'line-width': w(16, 54), 'line-blur': w(9, 26), 'line-gradient': fade(0.35) } });
    map.addLayer({ id: 'road-ahead', type: 'line', source: 'ahead', layout: lay, paint: { 'line-width': w(6, 21), 'line-gradient': fade(0.75) } });
    map.addLayer({ id: 'route-alt', type: 'line', source: 'route-alt', layout: lay, paint: { 'line-color': '#4b525c', 'line-width': w(3, 9) } });
    map.addLayer({ id: 'route-glow', type: 'line', source: 'route', layout: lay, paint: { 'line-color': '#2f7bff', 'line-width': w(16, 54), 'line-blur': w(9, 26), 'line-opacity': 0.55 } });
    map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: lay, paint: { 'line-color': '#1f6fff', 'line-width': w(6, 21) } });
    map.addLayer({ id: 'route-core', type: 'line', source: 'route', layout: lay, paint: { 'line-color': '#a9d4ff', 'line-width': w(2.4, 7.5), 'line-opacity': 0.95 } });
    map.addSource('brake', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addSource('corner', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'brake-zone', type: 'line', source: 'brake', layout: lay, paint: { 'line-color': '#ffb020', 'line-width': w(6, 21), 'line-opacity': 0.95 } });
    map.addLayer({ id: 'corner-zone', type: 'line', source: 'corner', layout: lay, paint: { 'line-color': '#ff3b4a', 'line-width': w(6, 21), 'line-opacity': 0.95 } });
    mapReady = true;
    if (pendingLine) setLine(pendingLine[0], pendingLine[1]);
  });
  const userMove = e => { if (e.originalEvent) { follow = false; $('recenter').classList.add('on'); } };
  map.on('dragstart', userMove); map.on('rotatestart', userMove);
  map.touchZoomRotate.disableRotation(); // two-finger pinch only zooms, so it never knocks the map off follow mode
  map.on('zoomstart', e => { if (e.originalEvent) userZooming = true; });
  // hands off while a finger is on the map: moving the camera mid-gesture would cancel your pinch
  try {
    const mc = map.getCanvasContainer(); let wheelT = 0;
    mc.addEventListener('touchstart', () => { touching = true; }, { passive: true });
    const lift = e => { if (!e.touches || e.touches.length === 0) touching = false; kick(); };
    mc.addEventListener('touchend', lift, { passive: true }); mc.addEventListener('touchcancel', lift, { passive: true });
    mc.addEventListener('wheel', () => { touching = true; clearTimeout(wheelT); wheelT = setTimeout(() => { touching = false; kick(); }, 400); }, { passive: true });
  } catch (e) {}
  map.on('zoomend', e => {
    userZooming = false;
    if (!e.originalEvent) return;
    zoomAdj = Math.max(-9, Math.min(2, map.getZoom() - autoZoom)); camZ = map.getZoom(); // remember how far you pinched
    if (!follow && S.tilt) map.easeTo({ pitch: pitchFor(map.getZoom(), 66), duration: 400 }); // browsing the map: flatten or tilt to suit the zoom
  });
}
const ROAD = '#3a4255', ROAD_EDGE = '#a7afbd'; // one colour for every street, with a silver edge (racing theme)
// road width in pixels by road class (OpenMapTiles 'class'), growing smoothly with zoom
const RW = { motorway: [2.4, 12, 52, 140, 370], trunk: [2.2, 11, 46, 124, 330], primary: [2, 10, 40, 108, 290], secondary: [1.6, 8.5, 32, 86, 232],
  tertiary: [1.2, 7, 26, 70, 190], minor: [0.7, 4.5, 18, 46, 124], service: [0.3, 2.2, 10, 26, 70], track: [0.2, 1, 4.2, 11, 31], path: [0.2, 0.9, 3.5, 10, 25] }; // main roads wider than side streets
const RZ = [12, 15, 17, 19, 21];
function roadWidth(fallback, edge = 0) { // fallback: which size to use when the map data has no class; edge: extra px for the road-edge layer
  const W_ = (c, k) => RW[c][k] + (k ? edge * (k + 1) / 2 : 0);
  const byClass = k => ['match', ['get', 'class'],
    'motorway', W_('motorway', k), 'trunk', W_('trunk', k), 'primary', W_('primary', k), 'secondary', W_('secondary', k), 'tertiary', W_('tertiary', k),
    ['minor', 'residential', 'unclassified', 'street', 'living_street'], W_('minor', k), 'service', W_('service', k), 'track', W_('track', k), ['path', 'footway', 'cycleway', 'pedestrian', 'steps'], W_('path', k),
    W_(fallback, k)];
  const e = ['interpolate', ['exponential', 1.6], ['zoom']];
  RZ.forEach((z, k) => e.push(z, byClass(k)));
  return e;
}
function roadGuess(id) { // size to use if a road layer's features carry no class
  return /mot|motorway|highway/.test(id) ? 'motorway' : /trunk/.test(id) ? 'trunk' : /pri|primary|major/.test(id) ? 'primary' : /sec/.test(id) ? 'secondary'
    : /ter/.test(id) ? 'tertiary' : /serv/.test(id) ? 'service' : /path|foot|cycle|ped|step/.test(id) ? 'path' : /track/.test(id) ? 'track' : 'minor';
}
function tintMap() {
  const set = (id, prop, v) => { try { map.setPaintProperty(id, prop, v); } catch (e) {} };
  const setL = (id, prop, v) => { try { map.setLayoutProperty(id, prop, v); } catch (e) {} };
  for (const l of map.getStyle().layers) {
    const id = l.id, src = l['source-layer'] || '';
    if (l.type === 'background') set(id, 'background-color', '#0e1628');
    else if (l.type === 'fill') {
      set(id, 'fill-color', /water/.test(id) ? '#0a1d3c' : /building/.test(id) ? '#0d162b' : '#0a1224');
      if (/building/.test(id)) { set(id, 'fill-translate', [0, 0]); set(id, 'fill-outline-color', '#0d162b'); set(id, 'fill-opacity', ['interpolate', ['linear'], ['zoom'], 14, 0, 15.5, 0.7]); } // flat and quiet
    } else if (l.type === 'line') {
      const isRoad = src === 'transportation' || /road|street|highway|motorway|trunk|primary|secondary|tertiary|minor|service|tunnel|bridge|link|path|track/.test(id);
      if (/rail/.test(id)) { set(id, 'line-color', '#141c2c'); set(id, 'line-width', ['interpolate', ['linear'], ['zoom'], 13, 0.5, 18, 2, 21, 4]); continue; } // railways: a faint thin line, never a street
      if (/path|foot|cycle|ped|step|track/.test(id)) { set(id, 'line-color', '#121c30'); set(id, 'line-opacity', 0.8); continue; } // footpaths: faint, so streets read clearly
      if (/water|river|stream|canal/.test(id) || src === 'waterway') set(id, 'line-color', '#0d2650');
      else if (/boundary|admin/.test(id) || src === 'boundary') set(id, 'line-opacity', 0);
      else if (isRoad && /case|casing|outline/.test(id)) {                  // a fine lighter edge on every street: bends ahead read clearly
        set(id, 'line-color', ROAD_EDGE); set(id, 'line-opacity', 1); set(id, 'line-width', roadWidth(roadGuess(id), 3.2));
        setL(id, 'line-join', 'round'); setL(id, 'line-cap', 'round');
      }
      else if (isRoad) {
        set(id, 'line-color', ROAD);
        set(id, 'line-width', roadWidth(roadGuess(id)));        // wide motorways down to narrow lanes
        setL(id, 'line-join', 'round'); setL(id, 'line-cap', 'round'); // rounded bends and clean, joined intersections
      }
    } else if (l.type === 'symbol' && l.layout && l.layout['text-field']) {
      set(id, 'text-color', /place|city|town|suburb/.test(id) ? '#6f94c8' : '#7d8fb0'); set(id, 'text-halo-color', '#050b18'); set(id, 'text-halo-width', 1.5);
      if (/poi/.test(id)) set(id, 'text-opacity', 0);
    }
  }
}
const lineData = pts => pts ? { type: 'Feature', geometry: { type: 'LineString', coordinates: C.smoothLine(pts).map(p => [p[1], p[0]]) } } : { type: 'FeatureCollection', features: [] }; // smoothed for drawing only
function setLine(pts, alt) {
  if (!mapReady) { pendingLine = [pts, alt]; return; }
  pendingLine = null;
  map.getSource('route').setData(lineData(pts));
  map.getSource('route-alt').setData(lineData(alt));
}
function el(cls, html) { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; return d; }
function setDest(d) {
  if (destMarker) { destMarker.remove(); destMarker = null; }
  if (d && map) destMarker = new maplibregl.Marker({ element: el('dest', '') }).setLngLat([d.lon, d.lat]).addTo(map);
}
function mapCenter() { if (!map) return pos || start0; const c = map.getCenter(); return [c.lat, c.lng]; }
$('recenter').onclick = () => { follow = true; $('recenter').classList.remove('on'); moveMap(true); };

/* ---------- toast / bubble / voice ---------- */
let toastT;
function toast(msg) { const e = $('toast'); e.textContent = msg; e.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('on'), 2600); }
const synth = window.speechSynthesis;
let voices = [], jaVoices = [];
function loadVoices() {
  if (!synth) return;
  const all = synth.getVoices();
  voices = all.filter(v => /^en/i.test(v.lang)); jaVoices = all.filter(v => /^ja/i.test(v.lang));
  const sel = $('voicePick');
  sel.innerHTML = '<option value="">Automatic</option><option value="anime">Anime (Japanese voice)</option>' + voices.map(v => `<option value="${esc(v.voiceURI)}">${esc(v.name)} (${esc(v.lang)})</option>`).join('');
  sel.value = S.voiceURI;
}
if (synth) { loadVoices(); synth.onvoiceschanged = loadVoices; }
// female English voices (Android Google voice ids and common names), US first: closest to an English anime dub
const FEMALE = /female|woman|samantha|karen|zira|aria|jenny|ava|allison|susan|serena|moira|tessa|libby|natasha|sonia|x-sfg|x-tpc|x-iob|x-iog|x-tpf|x-aua|x-afh|x-gba|x-gbc|x-gbg|x-fis/i;
function animeVoice() {
  // a Japanese voice reading the English directions; if the phone has no Japanese voice, a high English one
  const ja = jaVoices.find(v => FEMALE.test(v.name + ' ' + v.voiceURI) && v.localService) || jaVoices.find(v => v.localService) || jaVoices[0];
  if (ja) return ja;
  const f = voices.filter(v => FEMALE.test(v.name + ' ' + v.voiceURI));
  return f.find(v => /en-US/i.test(v.lang) && v.localService) || f.find(v => /en-US/i.test(v.lang)) || f[0] || voices.find(v => /en-US/i.test(v.lang)) || voices[0] || null;
}
function pickVoice() {
  if (S.voiceURI === 'anime') return animeVoice();
  if (S.voiceURI) { const v = voices.find(v => v.voiceURI === S.voiceURI); if (v) return v; }
  return voices.find(v => /en-AU/i.test(v.lang)) || voices.find(v => /en-GB/i.test(v.lang)) || voices[0] || null;
}
// say(): speak a guidance line. force = spoken even when voice guidance is off (driver asked for it)
function say(text, opts = {}) {
  if (opts.show) toast(text);
  if (!synth || (!S.voice && !opts.force)) return;
  if (opts.urgent || opts.force) synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice(); if (v) { u.voice = v; u.lang = v.lang; }
  if (S.voiceURI === 'anime') { const ja = v && /^ja/i.test(v.lang); u.pitch = ja ? 1.25 : 1.5; u.rate = ja ? 1.0 : 1.05; if (!v) u.lang = 'ja-JP'; }
  synth.speak(u);
}

/* ---------- state ---------- */
let rawSpeed = 0, pos = null, speedMs = 0, heading = null, lastFix = null, sim = null;
let limit = null, roadName = '', overSince = 0, lastOverWarn = 0;
let nav = null; // {route, dest, k, said, off, lastReroute, s}

/* ---------- position pipeline ---------- */
const meHTML = '<img src="icons/arrow.png" alt="" draggable="false">';
function onFix(lat, lon, spd, hdg, acc, fromSim) {
  if (sim && !fromSim) return;
  const now = Date.now(), p = [lat, lon];
  if (lastFix) {
    const d = C.dist(lastFix.p, p), dt = (now - lastFix.t) / 1000;
    if (spd == null || isNaN(spd) || spd < 0) spd = dt > 0.3 ? d / dt : speedMs;
    if ((hdg == null || isNaN(hdg) || spd < 1.5) && d > 6) hdg = C.bearing(lastFix.p, p);
  }
  rawSpeed = spd == null || isNaN(spd) ? 0 : spd;
  speedMs = spd == null || isNaN(spd) ? 0 : speedMs * 0.3 + spd * 0.7;
  if (hdg != null && !isNaN(hdg) && speedMs > 1) heading = hdg;
  if (!lastFix || C.dist(lastFix.p, p) > 3 || now - lastFix.t > 3000) lastFix = { p, t: now };
  pos = p;
  if (!fromSim) store.set('lastPos', p);
  if (map && !meMarker) meMarker = new maplibregl.Marker({ element: el('me', meHTML), rotationAlignment: 'map', pitchAlignment: 'viewport', subpixelPositioning: true }).setLngLat([lon, lat]).addTo(map); // stands upright facing you, still turns with your heading
  glideTo(p);
  updateSpeed();
  roadTick();
  maybeFetchLimit();
  if (nav) navTick(acc); else { renderIdle(); freeCornerTick(); }
  updateAhead();
  updateTrack();
}
/* the road you're on, as a line the arrow can ride along: your route, or (free driving) your street ahead */
let trk = null;            // { line, s, t }: the latest fix projected onto that line
function navLine() { return nav ? (nav.route._disp || (nav.route._disp = C.polyline(C.smoothLine(nav.route.pts)))) : null; } // same curve as the drawn route
function updateTrack() {
  const line = nav ? navLine() : freeRoad ? (freeRoad.line || (freeRoad.line = C.polyline(C.smoothLine(freeRoad.pts)))) : null;
  if (!line || !pos || line.total < 5) { trk = null; return; }
  const sn = C.snap(line, pos), now = performance.now();
  // turning off the line (e.g. at a junction while free driving): let go straight away instead of riding on past it
  const turning = heading != null && speedMs > 2.5 && Math.abs(angDelta(C.tangentAt(line, sn.s, 8), heading)) > (nav ? 50 : 35);
  if (!(sn.d < (nav ? 30 : 22) && (!nav || !nav.off)) || turning) { trk = null; return; }
  // along-the-road Kalman filter: position from the fix (a few metres of noise), speed from the phone (accurate).
  // The arrow follows this estimate, so GPS jitter along the road doesn't make it surge and slow down.
  const z = sn.s, zv = Math.max(0, rawSpeed);
  if (!trk || !trk.kf) { trk = { line, s: z, t: now, kf: { s: z, v: zv, P: [[16, 0], [0, 1]] } }; return; }
  const kf = trk.kf, dt = Math.min(5, (now - trk.t) / 1000);
  let s = kf.s + kf.v * dt;
  if (trk.line !== line) { const sn2 = C.snap(line, C.pointAt(trk.line, s), true); if (sn2.d < 20) s = sn2.s; else { trk = { line, s: z, t: now, kf: { s: z, v: zv, P: [[16, 0], [0, 1]] } }; return; } }
  const q = 1.5, P = kf.P, d2 = dt * dt;
  let p00 = P[0][0] + dt * (P[0][1] + P[1][0]) + d2 * P[1][1] + q * d2 * d2 / 4, p01 = P[0][1] + dt * P[1][1] + q * d2 * dt / 2, p11 = P[1][1] + q * d2;
  const r0 = 3.5 * 3.5, r1 = 0.5 * 0.5;                                  // fix ~3.5 m, speed ~0.5 m/s
  // update with z = [s, v], H = I
  const S00 = p00 + r0, S01 = p01, S11 = p11 + r1, det = S00 * S11 - S01 * S01;
  const i00 = S11 / det, i01 = -S01 / det, i11 = S00 / det;
  const K00 = p00 * i00 + p01 * i01, K01 = p00 * i01 + p01 * i11, K10 = p01 * i00 + p11 * i01, K11 = p01 * i01 + p11 * i11;
  const e0 = z - s, e1 = zv - kf.v;
  kf.s = s + K00 * e0 + K01 * e1; kf.v = Math.max(0, kf.v + K10 * e0 + K11 * e1);
  const n00 = (1 - K00) * p00 - K01 * p01, n01 = (1 - K00) * p01 - K01 * p11, n11 = -K10 * p01 + (1 - K11) * p11;
  kf.P = [[n00, n01], [n01, n11]];
  trk = { line, s: kf.s, t: now, kf };
}
// tilt only when zoomed in: fully tilted from zoom 16.5, flat top-down view by zoom 14
const FLAT_Z = 16.7, TILT_Z = 17.5; // ~500 m across a phone screen at zoom 16.7
const pitchFor = (z, full) => z >= TILT_Z ? full : z <= FLAT_Z ? 0 : full * (z - FLAT_Z) / (TILT_Z - FLAT_Z);
let zoomAdj = 0, autoZoom = 17.5; // pinch zoom is remembered on top of the automatic speed-based zoom
function camTarget() {
  const kmh = speedMs * 3.6, tilt = S.tilt;
  autoZoom = kmh < 25 ? 19.8 : kmh < 50 ? 19.5 : kmh < 80 ? 19.1 : 18.6; // very close-in, steeply tilted: the road ahead fills the screen
  const fast = Math.min(1, kmh / 100);                                   // look further down the road the faster you go
  const wind = roadAhead ? Math.min(1, Math.max(0, (roadAhead.twist - 60) / 420)) : 0; // 0 = straight, 1 = very winding
  const zoom = Math.max(10, Math.min(21, autoZoom + zoomAdj - 0.5 * wind + fitAdj)); // winding: pull out to show the next few bends
  return { zoom,
    pitch: tilt ? pitchFor(zoom, 68 - 9 * wind) : 0,                                     // straight: flatter, longer view; winding: more overhead to read the shape
    tilt, top: tilt ? Math.round(window.innerHeight * (0.30 + 0.08 * fast + 0.04 * (1 - wind))) : 0, bottom: tilt ? 0 : 160 };
}
// one-off camera moves (start/end route, re-centre, settings): a short eased move
let camBusyUntil = 0;
function moveMap(force) {
  if (!map || !pos || (!follow && !force)) return;
  const c = camTarget(), p = disp || pos, b = c.tilt ? (camB != null ? camB : dispH != null ? dispH : 0) : 0;
  camBusyUntil = performance.now() + 950;
  map.easeTo({ center: [p[1], p[0]], zoom: c.zoom, bearing: b, pitch: c.pitch, padding: { top: c.top, bottom: c.bottom, left: 0, right: 0 }, duration: 900 });
  camZ = c.zoom; camP = c.pitch; camTop = c.top;
  kick();
}
/* smooth follow camera: between GPS fixes the arrow keeps moving along your heading at your speed (prediction),
   eases toward each new fix, and the map follows it every frame. All smoothing is time-based, so it's the same on any phone. */
let dispS = null, dispV = 0, dispLine = null, onTrack = 0;
let userZooming = false, touching = false, disp = null, dispH = null, fix = null, raf = 0, lastFrame = 0, camZ = null, camP = null, camTop = null, camB = null, fitAdj = 0;
let roadAhead = null; // { route, s, t, twist, cpts } refreshed on every GPS fix
function updateAhead() {
  let route = null, s = 0, list = [];
  if (nav) { route = nav.route; s = nav.s; list = nav.corners && nav.corners.length ? nav.corners : (nav.camCorners || (nav.camCorners = C.corners(nav.route, { style: S.cstyle }))); }
  else if (freeAhead) { route = freeAhead.route; list = freeAhead.list; }
  if (!route) { roadAhead = null; return; }
  const span = Math.min(600, route.total - s);
  let tot = 0, prevB = null, last = C.pointAt(route, s);
  for (let d = 20; d <= span; d += 20) { const p = C.pointAt(route, s + d), b = C.bearing(last, p); if (prevB != null) tot += Math.abs(angDelta(prevB, b)); prevB = b; last = p; }
  const twist = span > 100 ? tot / (span / 1000) : 0;                  // degrees of turning per km ahead
  const c = list.find(c => c.sEnd > s && c.sStart - s < 400 && c.v < 20); // a real bend (advised under ~70 km/h) coming up
  const cpts = c ? [0, 0.25, 0.5, 0.75, 1].map(f => C.pointAt(route, Math.max(s, c.sStart + (c.sEnd - c.sStart) * f))) : null;
  roadAhead = { route, s, t: performance.now(), twist, cpts };
}
function cornerOnScreen() { // 1 = needs zooming out, -1 = comfortably inside, 0 = fine
  if (!roadAhead || !roadAhead.cpts) return -1;
  const W = window.innerWidth, H = window.innerHeight, top = H * 0.2, bot = H - 90;
  let out = false, inside = true;
  for (const p of roadAhead.cpts) {
    const q = map.project([p[1], p[0]]);
    if (q.x < W * 0.06 || q.x > W * 0.94 || q.y < top || q.y > bot) out = true;
    if (q.x < W * 0.18 || q.x > W * 0.82 || q.y < top + H * 0.08) inside = false;
  }
  return out ? 1 : inside ? -1 : 0;
}
const angDelta = (a, b) => ((b - a + 540) % 360) - 180;
const ease = (dt, tau) => 1 - Math.exp(-dt / tau);
function glideTo(p) {
  const now = performance.now(), moving = speedMs > 0.7 && heading != null, h = (heading || 0) * Math.PI / 180;
  fix = { p, t: now, vLat: moving ? speedMs * Math.cos(h) / 110540 : 0, vLon: moving ? speedMs * Math.sin(h) / (111320 * Math.cos(p[0] * Math.PI / 180)) : 0 };
  if (!disp) disp = p.slice();
  kick();
}
function kick() { if (!raf) raf = requestAnimationFrame(frame); }
function frame(now) {
  raf = 0;
  if (!map || !fix) return;
  const dt = lastFrame ? Math.min(0.25, (now - lastFrame) / 1000) : 1 / 60; // real elapsed time, so a slow or skipped frame never makes the arrow fall behind
  lastFrame = now;
  let busy = false, tgtH = null;
  if (trk) {
    // on a road: the arrow moves along the road line at your speed and is gently corrected toward each fix,
    // so it stays exactly on the street and follows its curves between GPS updates
    const L = trk.line;
    if (dispLine !== L) { const sn = disp ? C.snap(L, disp, true) : null; dispS = sn && sn.d < 15 ? sn.s : null; dispLine = L; }
    const kv = trk.kf ? trk.kf.v : speedMs, age = Math.min(nav ? 2 : 1.2, (now - trk.t) / 1000), sPred = trk.s + kv * age;
    if (dispS == null || Math.abs(sPred - dispS) > 40) { dispS = sPred; dispV = kv; }
    else {
      const vt = Math.max(0, kv + Math.max(-3, Math.min(3, (sPred - dispS) / 1.2))); // catch up / fall back gently
      dispV += (vt - dispV) * ease(dt, 0.35); dispS += dispV * dt;
    }
    const v = dispV;
    dispS = Math.max(0, Math.min(L.total, dispS));
    const p = C.pointAt(L, dispS);
    onTrack = Math.min(1, onTrack + dt / 0.5);                              // lock on over half a second (no jump)
    const k = onTrack >= 1 && C.dist(disp, p) < 1.5 ? 1 : ease(dt, 0.25);       // any bigger change glides over, never jumps
    disp = disp ? [disp[0] + (p[0] - disp[0]) * k, disp[1] + (p[1] - disp[1]) * k] : p.slice();
    tgtH = C.tangentAt(L, dispS, 7);
    busy = v > 0 || onTrack < 1 || C.dist(disp, p) > 0.05;
  } else {
    onTrack = 0; dispLine = null; dispS = null;
    const age = Math.min(1.5, (now - fix.t) / 1000);                       // predict at most 1.5 s past the last fix
    const tgt = [fix.p[0] + fix.vLat * age, fix.p[1] + fix.vLon * age];
    if (C.dist(disp, tgt) > 80) disp = tgt.slice();                         // big jump (first fix, new route, sim restart): snap
    else { const a2 = ease(dt, 0.25); disp = [disp[0] + (tgt[0] - disp[0]) * a2, disp[1] + (tgt[1] - disp[1]) * a2]; }
    busy = (age < 1.5 && (fix.vLat || fix.vLon)) || C.dist(disp, tgt) > 0.3;
  }
  if (tgtH != null) {                                                       // on a road: point along it
    if (dispH == null) dispH = tgtH;
    const d = angDelta(dispH, tgtH); dispH = (dispH + d * ease(dt, 0.15) + 360) % 360; if (Math.abs(d) > 0.2) busy = true;
  } else if (heading != null && speedMs > 1.5) {                           // hold the heading when crawling, where GPS direction is noise
    if (dispH == null) dispH = heading;
    const d = angDelta(dispH, heading);
    if (Math.abs(d) > 0.2) { dispH = (dispH + d * ease(dt, 0.45) + 360) % 360; busy = true; } else dispH = heading;
  } else if (dispH == null && heading != null) dispH = heading;
  if (meMarker) { meMarker.setLngLat([disp[1], disp[0]]); if (dispH != null) meMarker.setRotation(dispH); }
  if (follow && !userZooming && !touching && now > camBusyUntil) {
    // anticipate: aim the camera at a point down the road, so it starts turning before you reach the bend
    let tb = dispH;
    if (trk && dispS != null && dispH != null) {
      const L = trk.line, look = Math.max(25, Math.min(120, speedMs * 2.5));  // ~2.5 s of road ahead
      if (dispS + 10 < L.total) {
        // turn into bends a little early (max 12 degrees ahead of the arrow): the arrow keeps pointing up the screen
        const lb = C.bearing(disp, C.pointAt(L, Math.min(L.total, dispS + look)));
        tb = (dispH + Math.max(-12, Math.min(12, angDelta(dispH, lb) * 0.55)) + 360) % 360;
      }
    } else if (roadAhead && speedMs > 3 && dispH != null) {
      const sNow = roadAhead.s + speedMs * Math.min(1.5, (now - roadAhead.t) / 1000);
      const look = Math.max(60, Math.min(220, speedMs * 5));       // ~5 s of road ahead
      if (sNow + look < roadAhead.route.total) {
        const lb = C.bearing(disp, C.pointAt(roadAhead.route, sNow + look));
        if (Math.abs(angDelta(dispH, lb)) < 80) tb = (dispH + angDelta(dispH, lb) * 0.9 + 360) % 360; // mostly the road ahead, a bit of your heading
      }
    }
    if (tb != null) { if (camB == null) camB = tb; const d = angDelta(camB, tb); camB = (camB + d * ease(dt, 0.4) + 360) % 360; if (Math.abs(d) > 0.2) busy = true; }
    // sharp corner coming: ease the zoom out until the whole corner fits, then ease back in afterwards
    const fit = cornerOnScreen();
    if (fit > 0) { fitAdj = Math.max(-1.0, fitAdj - 0.5 * dt); busy = true; }
    else if (fit < 0 && fitAdj < 0) { fitAdj = Math.min(0, fitAdj + 0.3 * dt); busy = true; }
    const c = camTarget(), az = ease(dt, 1.0);
    if (camZ == null) camZ = map.getZoom();
    if (camP == null) camP = map.getPitch();
    if (camTop == null) camTop = c.top;
    camZ += (c.zoom - camZ) * az; camP += (c.pitch - camP) * az; camTop += (c.top - camTop) * az;
    if (Math.abs(c.zoom - camZ) > 0.01 || Math.abs(c.pitch - camP) > 0.1 || Math.abs(c.top - camTop) > 1) busy = true;
    map.jumpTo({ center: [disp[1], disp[0]], zoom: camZ, bearing: c.tilt && camB != null ? camB : 0, pitch: camP, padding: { top: camTop, bottom: c.bottom, left: 0, right: 0 } });
    if (map.redraw) map.redraw();                                         // draw the map now, in the same frame as the arrow (no wobble between them)
  }
  if (busy || now <= camBusyUntil) kick(); else lastFrame = 0;          // stop drawing when nothing is moving (saves battery)
}

/* ---------- speed + limit ---------- */
const toUnit = kmh => S.units === 'mph' ? kmh * 0.621371 : kmh;
function limitShown() { if (!limit) return null; return S.units === 'mph' ? (limit.mph || Math.round(limit.kmh * 0.621371 / 5) * 5) : limit.kmh; }
function updateSpeed() {
  const kmh = speedMs * 3.6, shown = kmh < 2 ? 0 : Math.round(toUnit(kmh));
  $('spd').textContent = shown;
  $('spdUnit').textContent = S.units === 'mph' ? 'mph' : 'km/h';
  const L_ = limitShown();
  $('limit').classList.toggle('on', !!L_); $('limit').textContent = L_ || '';
  const over = L_ && shown > L_ + Number(S.tol);
  $('speed').classList.toggle('over', !!over);
  if (over) {
    if (!overSince) overSince = Date.now();
    if (Date.now() - overSince > 3000 && Date.now() - lastOverWarn > 60000) { lastOverWarn = Date.now(); say(P().over(L_), { urgent: true }); }
  } else overSince = 0;
}
let limitAt = null, limitCtl = null;
/* ---------- road network around you (free drive: highlight your street, corners and speed limit ahead) ---------- */
let net = null, netBusy = false, netFail = 0, netWayAt = 0, freeRoad = null, aheadShown = false;
function netFetch() {
  if (!pos || netBusy || !navigator.onLine || Date.now() - netFail < 20000) return;
  if (net && C.dist(net.center, pos) < 450) return;
  netBusy = true; const center = pos.slice();
  const q = `[out:json][timeout:20];way(around:900,${center[0].toFixed(6)},${center[1].toFixed(6)})[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|service)$"][service!~"^(driveway|parking_aisle|drive-through|emergency_access)$"][access!~"^(private|no)$"];out body geom qt;`;
  fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: q }) })
    .then(r => r.ok ? r.json() : Promise.reject(r.status))
    .then(j => { net = C.roadNet(j.elements, center); netBusy = false; roadTick(); })
    .catch(() => { netBusy = false; netFail = Date.now(); });
}
function roadTick() {
  netFetch();
  const r = net && pos ? C.followRoad(net, pos, heading, nav ? 1 : 1500) : null;
  if (r) {
    netWayAt = Date.now();
    const lim = C.parseMaxspeed(r.way.tags.maxspeed), name = r.way.tags.name || r.way.tags.ref || '';
    if (name !== roadName || JSON.stringify(lim) !== JSON.stringify(limit)) { limit = lim; roadName = name; updateSpeed(); }
  }
  freeRoad = !nav && r && r.len > 30 ? r : null;
  if (!mapReady) return;
  if (S.ahead && freeRoad) { map.getSource('ahead').setData(lineData(freeRoad.pts)); aheadShown = true; }
  else if (aheadShown) { map.getSource('ahead').setData(lineData(null)); aheadShown = false; }
}
function maybeFetchLimit() {
  if (!pos || !navigator.onLine) return;
  if (Date.now() - netWayAt < 6000) return; // the road network around you already gives the limit
  const now = Date.now();
  if (limitAt) { const moved = C.dist(limitAt.p, pos), age = now - limitAt.t; if (age < 8000 || (moved < 120 && age < 45000)) return; }
  limitAt = { p: pos, t: now };
  if (limitCtl) limitCtl.abort();
  limitCtl = new AbortController();
  const [lat, lon] = pos;
  const q = `[out:json][timeout:8];way(around:30,${lat.toFixed(6)},${lon.toFixed(6)})[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|service)$"];out tags geom;`;
  fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: q }), signal: limitCtl.signal })
    .then(r => r.ok ? r.json() : Promise.reject(r.status))
    .then(j => {
      const w = C.pickWay(j.elements, pos, heading);
      curWay = w || null;
      if (!w) { limit = null; roadName = ''; } else { limit = C.parseMaxspeed(w.tags.maxspeed); roadName = w.tags.name || w.tags.ref || ''; }
      updateSpeed(); if (!nav) renderIdle();
    }).catch(() => {});
}

/* ---------- arrows ---------- */
const UP = 'M32 6 L50 26 H39 V58 H25 V26 H14 Z';
const RIGHT = 'M18 60 V36 Q18 22 32 22 H38 V10 L58 28 L38 46 V34 H34 Q31 34 31 37 V60 Z';
const UTURN = 'M18 58 V26 Q18 8 33 8 Q48 8 48 26 V36 H57 L42 54 L27 36 H36 V26 Q36 20 33 20 Q30 20 30 26 V58 Z';
function arrowSVG(icon, col = '#3d7bff') {
  const f = `fill="${col}"`;
  switch (icon) {
    case 'right': return `<path d="${RIGHT}" ${f}/>`;
    case 'left': return `<path d="${RIGHT}" ${f} transform="translate(64 0) scale(-1 1)"/>`;
    case 'slight right': return `<path d="${UP}" ${f} transform="rotate(35 32 40)"/>`;
    case 'slight left': return `<path d="${UP}" ${f} transform="rotate(-35 32 40)"/>`;
    case 'sharp right': return `<path d="${UP}" ${f} transform="rotate(130 32 34)"/>`;
    case 'sharp left': return `<path d="${UP}" ${f} transform="rotate(-130 32 34)"/>`;
    case 'uturn': return `<path d="${UTURN}" ${f}/>`;
    case 'roundabout': return `<circle cx="32" cy="38" r="12" stroke="${col}" stroke-width="7" fill="none"/><path d="M32 4 L44 18 H36 V28 H28 V18 H20 Z" ${f}/>`;
    case 'arrive': return `<path d="M32 6c-10 0-17 7.5-17 17 0 13 17 35 17 35s17-22 17-35c0-9.5-7-17-17-17zm0 23a6 6 0 110-12 6 6 0 010 12z" ${f}/>`;
    case 'compass': return `<circle cx="32" cy="32" r="26" fill="none" stroke="#2a3a5c" stroke-width="3"/><path d="M32 12l11 30-11-7-11 7z" ${f}/>`;
    default: return `<path d="${UP}" ${f}/>`;
  }
}

/* ---------- search / geocode / nearby ---------- */
let recents = store.get('recents', []);
function renderRecents() { $('recentLabel').style.display = recents.length ? 'block' : 'none'; $('recents').innerHTML = recents.map((r, i) => itemHTML(r, 'r' + i)).join(''); }
function itemHTML(r, id) {
  const d = pos ? C.fmtDist(C.dist(pos, [r.lat, r.lon]), S.units) : null;
  return `<button class="item" data-id="${id}"><div><div class="t">${esc(r.name)}</div><div class="s">${esc(r.sub || '')}</div></div>${d ? `<span class="d">${esc(d.n + ' ' + d.u)}</span>` : ''}</button>`;
}
let lastResults = [];
async function geocode(q) {
  const c = pos || mapCenter();
  const vb = `${c[1] - 1},${c[0] + 1},${c[1] + 1},${c[0] - 1}`;
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&q=${encodeURIComponent(q)}&viewbox=${vb}&bounded=0`, { headers: { 'Accept-Language': 'en' } });
  if (!r.ok) throw new Error('search ' + r.status);
  const j = await r.json();
  return j.map(x => { const parts = x.display_name.split(',').map(s => s.trim()); return { name: x.name || parts[0], sub: parts.slice(1, 4).join(', '), lat: +x.lat, lon: +x.lon }; })
    .sort((a, b) => C.dist(c, [a.lat, a.lon]) - C.dist(c, [b.lat, b.lon]));
}
const CAT = {
  fuel: { label: 'Fuel', say: 'servo', re: 'fuel' }, ev: { label: 'EV charging', say: 'charger', re: 'charging_station' },
  coffee: { label: 'Coffee', say: 'coffee', re: 'cafe' }, food: { label: 'Food', say: 'food stop', re: 'fast_food|restaurant' },
  toilets: { label: 'Toilets', say: 'toilets', re: 'toilets' }, parking: { label: 'Parking', say: 'parking', re: 'parking' }
};
const carCat = cat => cat === 'fuel' && S.fuel === 'ev' ? 'ev' : cat;
async function findNearby(cat) {
  const c = pos || mapCenter();
  const q = `[out:json][timeout:12];nwr(around:5000,${c[0].toFixed(6)},${c[1].toFixed(6)})[amenity~"^(${CAT[cat].re})$"];out center 60;`;
  const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: q }) });
  if (!r.ok) throw new Error('overpass ' + r.status);
  const j = await r.json();
  return j.elements.map(e => {
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon, t = e.tags || {};
    return { name: t.name || t.brand || t.operator || CAT[cat].label, sub: [t['addr:street'] && ((t['addr:housenumber'] || '') + ' ' + t['addr:street']).trim(), t['addr:suburb']].filter(Boolean).join(', ') || CAT[cat].label, lat, lon };
  }).filter(x => x.lat != null).sort((a, b) => C.dist(c, [a.lat, a.lon]) - C.dist(c, [b.lat, b.lon])).slice(0, 12);
}
function showResults(list, label) {
  lastResults = list;
  $('resultsLabel').style.display = 'block'; $('resultsLabel').textContent = label;
  $('results').innerHTML = list.length ? list.map((r, i) => itemHTML(r, 's' + i)).join('') : '<div class="note">Nothing found. Try another search.</div>';
}

/* ---------- routing: fastest or shortest, with avoid options ---------- */
async function valhalla(from, to, pref, plain) {
  const loc0 = { lat: from[0], lon: from[1] };
  if (heading != null && speedMs > 2) { loc0.heading = Math.round(heading); loc0.heading_tolerance = 60; }
  const auto = pref === 'shortest'
    ? { use_distance: 1, private_access_penalty: 100000, destination_only_penalty: 3000, service_penalty: 600, use_tracks: 0, use_living_streets: 0.2 } // shortest on public roads only
    : {};
  if (!plain && S.noHwy) { auto.use_highways = 0; auto.exclude_highways = true; }
  if (!plain && S.noToll) { auto.use_tolls = 0; auto.exclude_tolls = true; }
  if (!plain && S.noFerry) { auto.use_ferry = 0; auto.exclude_ferries = true; }
  const body = { locations: [loc0, { lat: to.lat, lon: to.lon }], costing: 'auto', costing_options: { auto }, units: 'kilometers', language: 'en-US', directions_options: { units: 'kilometers' } };
  const r = await fetch('https://valhalla1.openstreetmap.de/route?json=' + encodeURIComponent(JSON.stringify(body)));
  const j = await r.json();
  if (!r.ok || !j.trip) throw new Error(j.error || 'route ' + r.status);
  return C.buildRoute(C.fromValhalla(j.trip));
}
async function osrm(from, to, pref, exclude) { // backup engine; "shortest" = shortest of its alternatives; exclude e.g. 'toll,ferry'
  let url = `https://router.project-osrm.org/route/v1/driving/${from[1]},${from[0]};${to.lon},${to.lat}?overview=full&geometries=geojson&steps=true&alternatives=${pref === 'shortest' ? 3 : 'false'}`;
  if (heading != null && speedMs > 2) url += `&bearings=${Math.round(heading)},60;`;
  if (exclude) url += `&exclude=${exclude}`;
  const r = await fetch(url);
  if (!r.ok) throw new Error('route ' + r.status);
  const j = await r.json();
  if (j.code !== 'Ok' || !j.routes.length) throw new Error(j.code || 'no route');
  const pick = pref === 'shortest' ? j.routes.slice().sort((a, b) => a.distance - b.distance)[0] : j.routes[0];
  return C.buildRoute(pick);
}
async function fetchRoute(from, to, pref = S.route, plain) {
  let route;
  try { route = await valhalla(from, to, pref, plain); route.engine = 'valhalla'; }
  catch (e) { route = await osrm(from, to, pref); route.engine = 'osrm'; }
  route.pref = pref;
  return route;
}
let pendingRoute = null;
const clock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
let options = null; // { dest, fastest, shortest }
async function prepareRoute(dest, opts = {}) {
  const from = pos || (opts.allowCenter ? mapCenter() : null);
  if (!from) { toast('Waiting for your location. Check location access is on for this app.'); return; }
  toast('Finding routes…');
  const [f, sh] = await Promise.allSettled([fetchRoute(from, dest, 'fastest'), fetchRoute(from, dest, 'shortest')]);
  const fastest = f.status === 'fulfilled' ? f.value : null, shortest = sh.status === 'fulfilled' ? sh.value : null;
  if (!fastest && !shortest) { toast('Couldn’t get a route there. Check your connection.'); return; }
  recents = [dest, ...recents.filter(r => !(Math.abs(r.lat - dest.lat) < 1e-4 && Math.abs(r.lon - dest.lon) < 1e-4))].slice(0, 8);
  store.set('recents', recents);
  closeSheets();
  options = { dest, fastest, shortest };
  if (!options[S.route]) S.route = fastest ? 'fastest' : 'shortest';
  if (opts.go) { startNav(options[S.route], dest); return; }
  showOptions(true);
}
function showOptions(fit) {
  $('toast').classList.remove('on');
  const { dest, fastest, shortest } = options, chosen = options[S.route], other = options[S.route === 'fastest' ? 'shortest' : 'fastest'];
  pendingRoute = { route: chosen, dest };
  setLine(chosen.pts, other && Math.abs(other.distance - chosen.distance) > 30 ? other.pts : null); setDest(dest);
  follow = false; $('recenter').classList.add('on');
  if (map && fit) {
    const b = new maplibregl.LngLatBounds(); [...chosen.pts, ...(other ? other.pts : [])].forEach(p => b.extend([p[1], p[0]]));
    map.fitBounds(b, { padding: { top: 130, bottom: Math.round(window.innerHeight * 0.55), left: 40, right: 40 }, pitch: 0, bearing: 0, duration: 800 });
  }
  $('rsTitle').textContent = dest.name; $('rsSub').textContent = dest.sub || '';
  const same = fastest && shortest && Math.abs(fastest.distance - shortest.distance) < 30;
  const card = (k, r) => {
    const label = k === 'fastest' ? 'Fastest' : 'Shortest distance';
    if (!r) return `<div class="opt off"><span class="k">${label}</span><b>–</b><span>Not available</span></div>`;
    const d = C.fmtDist(r.distance, S.units), o = options[k === 'fastest' ? 'shortest' : 'fastest'];
    let tag = '';
    if (o && !same) {
      if (k === 'shortest' && o.distance - r.distance > 50) { const x = C.fmtDist(o.distance - r.distance, S.units); tag = `${x.n} ${x.u} shorter`; }
      if (k === 'fastest' && o.duration - r.duration > 45) tag = `${C.fmtDur(o.duration - r.duration).short.trim()} quicker`;
    }
    return `<button class="opt${S.route === k ? ' on' : ''}" data-pref="${k}"><span class="k">${label}</span><b>${esc(C.fmtDur(r.duration).short.trim())}</b><span>${esc(d.n + ' ' + d.u)} · ${esc(clock(Date.now() + r.duration * 1000))}</span>${tag ? `<em>${esc(tag)}</em>` : ''}</button>`;
  };
  $('rsInfo').innerHTML = `<div class="opts">${card('fastest', fastest)}${card('shortest', shortest)}</div>` +
    (same ? '<p class="note">Fastest and shortest are the same roads this time.</p>' : '') +
    `<div class="chips" id="avoidChips"><button class="chip${S.noHwy ? ' on' : ''}" data-av="noHwy">Avoid motorways</button><button class="chip${S.noToll ? ' on' : ''}" data-av="noToll">Avoid tolls</button><button class="chip${S.noFerry ? ' on' : ''}" data-av="noFerry">Avoid ferries</button></div>` +
    (chosen.engine === 'osrm' ? '<p class="note">Backup routing in use, so avoid options don’t apply right now.</p>' : '');
  openSheet('routeSheet', true);
}
$('rsInfo').onclick = e => {
  const o = e.target.closest('[data-pref]');
  if (o) { S.route = o.dataset.pref; save(); syncSettings(); showOptions(false); return; }
  const a = e.target.closest('[data-av]');
  if (a && options) { S[a.dataset.av] = !S[a.dataset.av]; save(); syncSettings(); prepareRoute(options.dest, { allowCenter: true }); }
};
function startNav(route, dest, quiet, noTick) {
  pendingRoute = null;
  nav = { route, dest, k: 1, said: {}, off: 0, lastReroute: 0, s: 0, evade: !!dest.evade, corners: S.corners ? C.corners(route, { style: S.cstyle }) : [], cornerSaid: new Set() };
  document.body.classList.toggle('evade', nav.evade);
  setLine(route.pts, null); setDest(dest);
  follow = true; $('recenter').classList.remove('on');
  document.body.classList.add('nav');
  if (!quiet) say(P().start(dest.name, C.fmtDur(route.duration).say, C.fmtDist(route.distance, S.units).say, route.pref || S.route));
  syncRoutePill();
  if (pos && !noTick) navTick(); else renderNav(0);
  moveMap(true);
}
function endNav(silent) {
  stopSim();
  nav = null; pendingRoute = null; options = null;
  setLine(null, null); setDest(null); clearCorner();
  $('then').style.display = 'none'; document.body.classList.remove('nav', 'evade');
  renderIdle();
  if (!silent) toast('Route ended');
  follow = true; $('recenter').classList.remove('on'); moveMap(true);
}
function renderIdle() { if (!nav) document.body.classList.remove('nav'); }
function navTick(acc) {
  const r = nav.route, sn = C.snap(r, pos);
  if (sn.d > 50 && (acc == null || acc < 45)) nav.off++; else nav.off = 0;
  if (nav.off >= 3 && Date.now() - nav.lastReroute > 12000) { reroute(); return; }
  nav.s = Math.max(nav.s - 30, sn.s);
  if (nav.evade && !nav.extending && r.total - nav.s < 350) { nav.extending = true; evade(true); }  // keep the escape going
  if (r.total - nav.s < 30) { arrive(); return; }
  renderNav(nav.s);
}
function renderNav(s) {
  const r = nav.route, k = C.nextStepIndex(r, s), step = r.steps[k], desc = C.describe(step);
  const toNext = Math.max(0, r.stepAlong[k] - s), d = C.fmtDist(toNext, S.units);
  $('tArrow').innerHTML = arrowSVG(desc.icon, '#f2f4f7'); $('top').dataset.icon = desc.icon; $('top').dataset.m = Math.round(toNext);
  $('tDist').textContent = `${d.n} ${d.u}`;
  const onWord = /^continue/.test(desc.verb) ? ' on' : ' onto';
  $('tVerb').textContent = desc.type === 'arrive' ? 'Arrive at' : cap(desc.verb) + (desc.road ? onWord : '');
  $('tRoad').textContent = desc.type === 'arrive' ? nav.dest.name : desc.road;
  const nk = k + 1;
  if (nk < r.steps.length && r.stepAlong[nk] - r.stepAlong[k] < 150 && !C.describe(r.steps[nk]).minor) {
    $('thenArrow').innerHTML = arrowSVG(C.describe(r.steps[nk]).icon, '#8b929c'); $('then').style.display = 'flex'; $('then').style.top = ($('top').getBoundingClientRect().bottom - 1) + 'px';
  } else $('then').style.display = 'none';
  const remain = Math.max(0, r.total - s), secs = r.duration * (remain / Math.max(1, r.total)), rd = C.fmtDist(remain, S.units);
  $('tripBig').textContent = clock(Date.now() + secs * 1000);
  $('tripSub').textContent = `${C.fmtDur(secs).short.trim()} • ${rd.n} ${rd.u}`;
  cornerTick(s);
  // voice prompts
  if (k !== nav.k) { nav.k = k; nav.said = {}; }
  if (desc.minor || !pos) return;
  const v = Math.max(speedMs, 8);
  const far = Math.max(500, v * 22), near = Math.max(150, v * 9), now = Math.max(35, v * 3);
  let ph = null;
  if (toNext <= now && !nav.said.now) ph = 'now';
  else if (toNext <= near && toNext > now && !nav.said.near) ph = 'near';
  else if (toNext <= far && toNext > near * 1.6 && !nav.said.far && r.stepAlong[k] - r.stepAlong[k - 1] > far * 0.8) ph = 'far';
  if (!ph) return;
  nav.said[ph] = true; if (ph === 'now') nav.said.near = nav.said.far = true; if (ph === 'near') nav.said.far = true;
  if (desc.type === 'arrive') { if (ph !== 'now') say(`In ${d.say}, ${desc.verb}.`); return; }
  let line = P().turn(ph, d.say, desc.verb, desc.road);
  const nx = r.steps[k + 1];
  if (ph === 'now' && nx && r.stepAlong[k + 1] - r.stepAlong[k] < 150 && !C.describe(nx).minor) line += ` Then ${C.describe(nx).verb}.`;
  say(line, { urgent: ph === 'now' });
}
async function reroute() {
  if (!nav || !pos) return;
  nav.lastReroute = Date.now(); nav.off = 0;
  if (nav.evade) { evade(true); return; } // went your own way: carry on escaping from here, still away from where you started
  say(P().reroute()); document.dispatchEvent(new CustomEvent('codriver', { detail: 'reroute' }));
  try { const dest = nav.dest, route = await fetchRoute(pos, dest, nav.route.pref || S.route); startNav(route, dest, true); }
  catch (e) { toast('Reroute failed, will retry'); }
}
function arrive() {
  const n = nav.dest.name, ev = nav.evade, o = nav.dest.origin; endNav(true);
  if (ev) { const d = C.fmtDist(C.dist(o, pos || o), S.units); say(`End of the evade route. You're ${d.say} from where you started. Press evade to keep going.`, { force: true }); toast(`${d.n} ${d.u} from where you pressed Evade`); return; }
  say(P().arrive(), { urgent: true }); toast('Arrived at ' + n); document.dispatchEvent(new CustomEvent('codriver', { detail: 'arrive' }));
}

/* ---------- evade: zig-zag away from where the button was pressed, through roads only ---------- */
async function valhallaVia(from, wps, avoidRing) {
  const loc0 = { lat: from[0], lon: from[1], type: 'break' };
  if (heading != null && speedMs > 2) { loc0.heading = Math.round(heading); loc0.heading_tolerance = 45; }
  const filt = { min_road_class: 'tertiary', max_road_class: 'primary', exclude_ramp: true }; // turn points only on proper through roads: no cul-de-sacs, lanes or motorway ramps
  const locs = [loc0, ...wps.map((w, i) => ({ lat: w[0], lon: w[1], type: i === wps.length - 1 ? 'break' : 'through', radius: 400, search_filter: filt }))];
  const body = { locations: locs, costing: 'auto', units: 'kilometers', language: 'en-US',
    costing_options: { auto: { use_highways: 0.3, use_living_streets: 0, service_penalty: 300, use_tracks: 0, private_access_penalty: 100000, destination_only_penalty: 3000, gate_penalty: 600 } } };
  if (avoidRing) body.exclude_polygons = [avoidRing];                  // the road network behind you is off-limits
  const r = await fetch('https://valhalla1.openstreetmap.de/route?json=' + encodeURIComponent(JSON.stringify(body)));
  const j = await r.json();
  if (!r.ok || !j.trip) throw new Error(j.error || 'route ' + r.status);
  return C.buildRoute(C.fromValhalla(j.trip));
}
async function osrmVia(from, wps) {
  const coords = [from, ...wps].map(p => `${p[1]},${p[0]}`).join(';');
  const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=true&continue_straight=true`);
  const j = await r.json();
  if (j.code !== 'Ok' || !j.routes.length) throw new Error(j.code || 'no route');
  const route = j.routes[0];
  route.legs.slice(0, -1).forEach(l => { const a = l.steps[l.steps.length - 1]; if (a && a.maneuver.type === 'arrive') a.maneuver.type = 'notification'; });
  route.legs.slice(1).forEach(l => { const d = l.steps[0]; if (d && d.maneuver.type === 'depart') d.maneuver.type = 'notification'; });
  return C.buildRoute(route);
}
let evadeBusy = false;
// one candidate: block the area behind you (shrinking the block if the roads don't allow it), fall back to OSRM
async function evadeCandidate(from, hdg, wps) {
  const dir = hdg != null ? hdg : C.bearing(from, wps[Math.min(1, wps.length - 1)]); // standing still: "behind" = opposite the way the escape heads
  for (const rad of [1000, 0]) {
    try { return await valhallaVia(from, wps, rad ? C.wedgePolygon(from, dir, rad, 60) : null); } catch (e) {}
  }
  return osrmVia(from, wps);
}
/* ---------- escape far away (~100 km) and nearest police station ---------- */
async function valhallaTo(from, to, avoidRing) {
  const loc0 = { lat: from[0], lon: from[1] };
  if (heading != null && speedMs > 2) { loc0.heading = Math.round(heading); loc0.heading_tolerance = 60; }
  const body = { locations: [loc0, { lat: to[0], lon: to[1], radius: 2000, search_filter: { min_road_class: 'tertiary', exclude_ramp: true } }],
    costing: 'auto', units: 'kilometers', language: 'en-US',
    costing_options: { auto: { private_access_penalty: 100000, destination_only_penalty: 3000, use_tracks: 0, use_living_streets: 0, service_penalty: 300,
      use_tolls: 0, exclude_tolls: true, use_ferry: 0, exclude_ferries: true, exclude_unpaved: true } } }; // no tolls, ferries or dirt roads
  if (avoidRing) body.exclude_polygons = [avoidRing];                  // the roads right behind you are off-limits
  const r = await fetch('https://valhalla1.openstreetmap.de/route?json=' + encodeURIComponent(JSON.stringify(body)));
  const j = await r.json();
  if (!r.ok || !j.trip) throw new Error(j.error || 'route ' + r.status);
  return C.buildRoute(C.fromValhalla(j.trip));
}
async function escapeCandidate(from, brg, km) {
  const to = C.destPoint(from, brg, km * 1000);
  let route = null;
  for (const rad of [1000, 0]) { try { route = await valhallaTo(from, to, rad ? C.wedgePolygon(from, brg, rad, 60) : null); break; } catch (e) {} }
  if (!route) route = await osrm(from, { lat: to[0], lon: to[1] }, 'fastest', 'toll,ferry');
  route.brg = brg;
  return route;
}
// cont: true = carry on the same escape (going off route, reaching the end); 'new' = New way (a different direction)
async function evade(cont) {
  if (evadeBusy) return; evadeBusy = true;
  const carry = cont === true || cont === 'new';
  const here = pos || mapCenter();
  const origin = carry && nav && nav.evade && nav.dest.origin ? nav.dest.origin : here;
  const prevBrg = carry && nav && nav.route ? nav.route.brg : null;
  const wasSim = !!sim;
  if (!carry || cont === 'new') { closeSheets(); toast('Finding a way out…'); }
  let base = null;
  if (C.dist(origin, here) > 500) base = C.bearing(origin, here);       // already escaping: keep going the same way
  else if (heading != null && speedMs > 2) base = heading;              // moving: away means ahead
  const brgs = base != null ? [0, -35, 35, -70, 70].map(o => (base + o + 360) % 360)
    : [0, 60, 120, 180, 240, 300].map(b => (b + Math.random() * 30) % 360); // stopped: try all round, keep the best
  let best = null, bestScore = null;
  let targetKm = 50;
  const consider = route => {
    if (cont === 'new' && prevBrg != null && C.angDiff(route.brg, prevBrg) < 25) return; // New way: a genuinely different direction
    const sc = C.escapeScore(route, origin, here, targetKm * 1000);
    const rank = sc.ok ? 2 : sc.sane ? 1 : 0, bestRank = bestScore ? (bestScore.ok ? 2 : bestScore.sane ? 1 : 0) : -1;
    if (rank > bestRank || (rank === bestRank && sc.score > bestScore.score)) { best = route; bestScore = sc; }
  };
  for (const km of [50, 25]) {                                          // about 50 km away; 25 km if 50 km runs into the sea
    targetKm = km;
    const tries = await Promise.allSettled(brgs.map(b => escapeCandidate(here, b, km)));
    tries.forEach(t => { if (t.status === 'fulfilled') consider(t.value); });
    if (bestScore && (bestScore.ok || bestScore.sane)) break;
  }
  evadeBusy = false;
  if (!best || !(bestScore.ok || bestScore.sane)) {                    // never hand over a route that doubles back
    if (!carry) toast(best ? 'No clean way out from here yet. Drive on and press again' : 'Couldn\u2019t build an escape route, check your connection');
    if (nav) nav.extending = false; return;
  }
  $('toast').classList.remove('on');
  const end = best.pts[best.pts.length - 1], dir = C.compassName(C.bearing(here, end));
  best.pref = 'evade';
  const dest = { name: 'Escape ' + dir, sub: '', lat: end[0], lon: end[1], evade: true, origin };
  if (wasSim) startSim(best, dest); else { stopSim(); startNav(best, dest, true); }
  if (cont === true) say('Continuing away.');
  else say(`Escape route set, heading ${dir}. ${C.fmtDist(bestScore.gain, S.units).say} away, about ${C.fmtDur(best.duration).say}. Keep to the speed limit.`, { force: true });
}
let policeBusy = false;
async function policeRoute() {
  if (policeBusy) return; policeBusy = true;
  const here = pos || mapCenter();
  closeSheets(); toast('Finding the nearest police station…');
  try {
    const q = `[out:json][timeout:15];nwr(around:40000,${here[0].toFixed(6)},${here[1].toFixed(6)})[amenity=police];out center 40;`;
    const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: q }) });
    if (!r.ok) throw new Error('overpass ' + r.status);
    const list = C.policeList((await r.json()).elements, here).slice(0, 4);
    if (!list.length) throw new Error('none');
    const tries = await Promise.allSettled(list.map(p => fetchRoute(here, p, 'fastest', true).then(route => ({ p, route }))));
    const ok = tries.filter(t => t.status === 'fulfilled').map(t => t.value).sort((a, b) => a.route.duration - b.route.duration);
    if (!ok.length) throw new Error('no route');
    const { p, route } = ok[0];
    $('toast').classList.remove('on');
    if (sim) startSim(route, p); else { stopSim(); startNav(route, p, true); }
    say(`Heading to ${p.name}, ${C.fmtDur(route.duration).say} away. If you're in danger, call triple zero.`, { force: true });
  } catch (e) {
    toast('Couldn\u2019t find a police station nearby. In danger? Call 000');
    say(`I couldn't find a police station nearby. If you're in danger, call triple zero.`, { force: true });
  } finally { policeBusy = false; }
}
/* ---------- dashcam recording when Evade starts (saved on this phone only) ---------- */
const Rec = window.Recorder ? window.Recorder(
  () => ({ pos, speedMs, heading, limit: limitShown(), limitKmh: limit ? limit.kmh : null, road: roadName, units: S.units, route: nav && nav.route, dest: nav && nav.dest && nav.dest.name }),
  { toast, step: t => { if ($('recSheet').classList.contains('on') && $('recTest').disabled) $('recDiag').textContent = t; }, state: s => { const p = $('recPill'); p.dataset.s = s; p.classList.toggle('on', s !== 'off');
      p.querySelector('span').textContent = s === 'starting' ? 'Starting camera…' : s === 'saving' ? 'Saving…' : s === 'left' ? 'Save last recording' : 'REC · tap to stop'; } }) : null;
function recStart() { if (Rec && S.rec && !Rec.on) Rec.start().catch(() => { toast('Couldn\u2019t start recording'); $('recPill').classList.remove('on'); }); }
async function recStop() { const id = await Rec.stop(); if (id) { await renderRecs(id); openSheet('recSheet'); } }
$('recPill').onclick = () => { const s = $('recPill').dataset.s; if (s === 'on') recStop(); else if (s === 'left') openRecs(); };
const fmtMB = b => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB';
async function renderRecs(fresh) {
  const ls = Rec ? await Rec.list() : [];
  $('recList').innerHTML = ls.length ? ls.map(m => {
    const d = new Date(m.started), min = Math.max(1, Math.round(((m.ended || m.started) - m.started) / 60000));
    return `<div class="recItem${m.sid === fresh ? ' fresh' : ''}" data-id="${esc(m.sid)}"><div class="recInfo"><b>${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</b><span>${min} min \u2022 ${fmtMB(m.bytes || 0)}${m.exported ? ' \u2022 saved' : ''}</span></div>
      <div class="recBtns"><button data-a="save">Save</button><button data-a="share">Share</button><button data-a="del" aria-label="Delete"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button></div></div>`;
  }).join('') : '<p class="note">No recordings yet. Recording starts when you use Evade.</p>';
  syncRecPill(ls);
}
function syncRecPill(ls) {
  if (Rec && Rec.on) return;
  const p = $('recPill'), n = ls.filter(m => !m.exported && (m.bytes || 0) > 0).length;
  p.dataset.s = n ? 'left' : 'off'; p.classList.toggle('on', !!n);
  p.querySelector('span').textContent = n === 1 ? '1 recording to save' : n + ' recordings to save';
}
async function openRecs() { await renderRecs(); openSheet('recSheet'); }
$('recList').onclick = async e => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const id = b.closest('[data-id]').dataset.id;
  if (b.dataset.a === 'save') { if (await Rec.saveToPhone(id)) toast('Saving to your Downloads\u2026'); }
  else if (b.dataset.a === 'share') await Rec.share(id);
  else if (b.dataset.a === 'del') { if (!confirm('Delete this recording? This can\u2019t be undone.')) return; await Rec.remove(id); }
  setTimeout(renderRecs, 300);
};
$('recsBtn').onclick = () => openRecs();
$('recTest').onclick = async () => {
  if (!Rec) { $('recDiag').textContent = 'This browser can\u2019t record video.'; return; }
  if (Rec.on) { toast('Already recording'); return; }
  const out = $('recDiag'), b = $('recTest'); b.disabled = true;
  const ok = await Rec.start().catch(e => { out.textContent = 'Couldn\u2019t start at \u201c' + (Rec.diag().step || '?') + '\u201d: ' + (e && e.message); return false; });
  if (!ok) { b.disabled = false; return; }
  for (let i = 8; i > 0; i--) { out.textContent = 'Recording test\u2026 ' + i; await new Promise(r => setTimeout(r, 1000)); }
  const id = await Rec.stop(); const d = Rec.diag();
  const L = [
    'Rear camera: ' + (d.rear ? 'OK' : 'NO' + (d.rearError ? ' (' + d.rearError + ')' : '')),
    'Front camera: ' + (d.front ? 'OK' : 'NO' + (d.frontError ? ' (' + d.frontError + ')' : '')),
    'Sound: ' + (d.sound ? 'OK' : 'NO' + (d.micError ? ' (' + d.micError + ')' : '')),
    'Format: ' + (d.type || '?') + (d.tried && d.tried.length ? '  (tried: ' + d.tried.join(', ') + ')' : ''),
    'Video data: ' + (d.chunks || 0) + ' parts, ' + Math.round((d.bytes || 0) / 1e3) + ' KB',
    'Stored in app: ' + (d.dbError ? 'NO (' + d.dbError + ') \u2013 kept in memory instead' : (d.stored || 0) + ' parts OK'),
    d.error ? 'Recorder error: ' + d.error : '',
    'Installed app: ' + (d.standalone ? 'yes' : 'no') + ', secure: ' + (d.secure ? 'yes' : 'NO')
  ].filter(Boolean);
  out.textContent = L.join('\n');
  b.disabled = false; await renderRecs(id);
};
if (Rec) setTimeout(() => renderRecs(), 1500);
$('evFar').onclick = () => { recStart(); evade(false); };
$('evPolice').onclick = () => { recStart(); policeRoute(); };
$('evadeBtn').onclick = () => openSheet('evadeSheet');

/* ---------- simulation (test a route from the couch) ---------- */
function startSim(route, dest) {
  startNav(route, dest, false, true);
  stopSim();
  const r = route; let s = 0;
  sim = setInterval(() => {
    const step = nav ? C.nextStepIndex(r, s) : 0, toTurn = nav ? r.stepAlong[step] - s : 999;
    const vt = toTurn < 60 ? 7 : toTurn < 200 ? 12 : 16 + Math.sin(s / 400) * 3;
    s = Math.min(r.total, s + vt);
    let i = 0; while (i < r.cum.length - 2 && r.cum[i + 1] < s) i++;
    const seg = r.cum[i + 1] - r.cum[i] || 1, t = (s - r.cum[i]) / seg;
    const a = r.pts[i], b = r.pts[i + 1] || a, p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    onFix(p[0], p[1], vt, C.bearing(a, b), 5, true);
    if (s >= r.total || !nav) stopSim();
  }, 1000);
  toast('Simulating the drive');
}
function stopSim() { if (sim) { clearInterval(sim); sim = null; lastFix = null; } }

/* ---------- corner speeds + brake zones ---------- */
let cornerShown = '';
function setCornerLines(brake, corner) {
  if (!mapReady) return;
  map.getSource('brake').setData(lineData(brake));
  map.getSource('corner').setData(lineData(corner));
}
function clearCorner() { $('corner').classList.remove('on'); $('speed').classList.remove('corner'); if (cornerShown) { cornerShown = ''; setCornerLines(null, null); } }
function cornerTick(s) {
  if (!nav || !nav.corners || !nav.corners.length) { clearCorner(); return; }
  cornerCore(s, nav.route, nav.corners, nav.cornerSaid, c => c.sApex);
}
// no route set: look for bends ahead on the road you're on
let curWay = null;
const freeSaid = []; // bends already announced (positions), so each one is said once
let freeAhead = null; // road ahead when no route is set (used by corner advice and the camera)
function freeCornerTick() {
  freeAhead = null;
  if (!nav && freeRoad && pos) {
    const ll = freeRoad.pts.map(p => [p[1], p[0]]);
    const route = C.buildRoute({ geometry: { coordinates: ll }, duration: 0, distance: freeRoad.len,
      legs: [{ steps: [{ name: '', maneuver: { type: 'depart', location: ll[0] } }, { name: '', maneuver: { type: 'arrive', location: ll[ll.length - 1] } }] }] });
    const list = C.corners(route, { style: S.cstyle });
    freeAhead = { route, list };
    if (!S.corners || !list.length || speedMs < 3) { clearCorner(); return; }
    cornerCore(0, route, list, { has: c => freeSaid.some(p => C.dist(p, C.pointAt(route, c.sApex)) < 120), add: c => { freeSaid.push(C.pointAt(route, c.sApex)); if (freeSaid.length > 100) freeSaid.shift(); } }, c => c);
    return;
  }
  if (nav || !curWay || !pos || heading == null || speedMs < 3) { if (!nav) clearCorner(); return; }
  const g = curWay.geometry.map(n => [n.lat, n.lon]);
  if (g.length < 2) { clearCorner(); return; }
  let bi = 0, bd = Infinity;
  for (let i = 0; i < g.length - 1; i++) { const d = C.pointSegDist(pos, g[i], g[i + 1]); if (d < bd) { bd = d; bi = i; } }
  if (bd > 40) { clearCorner(); return; }
  const forward = C.angDiff(C.bearing(g[bi], g[bi + 1]), heading) < 90;
  const ahead = forward ? g.slice(bi + 1) : g.slice(0, bi + 1).reverse();
  const pts = [pos]; let len = 0;
  for (const p of ahead) { len += C.dist(pts[pts.length - 1], p); pts.push(p); if (len > 1500) break; }
  if (len < 60) { clearCorner(); return; }
  const ll = pts.map(p => [p[1], p[0]]);
  const route = C.buildRoute({ geometry: { coordinates: ll }, duration: 0, distance: len,
    legs: [{ steps: [{ name: '', maneuver: { type: 'depart', location: ll[0] } }, { name: '', maneuver: { type: 'arrive', location: ll[ll.length - 1] } }] }] });
  const list = C.corners(route, { style: S.cstyle });
  freeAhead = { route, list };
  if (!S.corners || !list.length) { clearCorner(); return; }
  cornerCore(0, route, list, { has: c => freeSaid.some(p => C.dist(p, C.pointAt(route, c.sApex)) < 120), add: c => { freeSaid.push(C.pointAt(route, c.sApex)); if (freeSaid.length > 100) freeSaid.shift(); } }, c => c);
}
function cornerCore(s, route, list, said, keyOf) {
  if (!pos) { clearCorner(); return; }
  const c = list.find(c => c.sEnd > s);
  if (!c || c.sStart - s > 1500) { clearCorner(); return; }
  const capMs = limit ? limit.kmh / 3.6 : Infinity;                // never advise above the posted limit
  const vAdv = Math.min(c.v, capMs), v0 = speedMs;
  const toCorner = Math.max(0, c.sStart - s);
  const decel = S.cstyle === 'spirited' ? 3.5 : S.cstyle === 'relaxed' ? 2.2 : 2.8;  // how hard you'd brake before a corner
  const bd = C.brakeDistance(v0, vAdv, decel, S.cstyle === 'spirited' ? 0.8 : 1.0), bStart = c.sStart - bd;
  const need = v0 > vAdv + 1.4;                                   // more than ~5 km/h over the corner speed
  const show = toCorner < Math.max(600, bd + v0 * 4) || s >= c.sStart;
  if (!show) { clearCorner(); return; }
  const adv = Math.max(5, Math.round(toUnit(vAdv * 3.6) / 5) * 5), d = C.fmtDist(toCorner, S.units);
  $('cornerV').textContent = adv;
  const tag = c.hairpin ? 'hairpin' : c.shape === 'tightens' ? 'tightens' : '';
  $('cornerD').textContent = (s >= c.sStart || toCorner < 20 ? 'now' : `${d.n} ${d.u}`) + (tag ? ' \u00b7 ' + tag : '');
  $('corner').classList.add('on');
  $('corner').classList.toggle('hot', need);
  $('corner').classList.toggle('left', c.dir === 'left'); $('corner').dataset.sev = c.hairpin ? 0 : c.sev;
  $('speed').classList.toggle('corner', need && s >= bStart - v0 * 3); // flash the speedometer when it's time to slow down
  const key = `${Math.round(Math.max(s, bStart) / 5)}|${Math.round(c.sApex)}|${need}|${route.total | 0}`;
  if (key !== cornerShown) {
    cornerShown = key;
    const b0 = Math.max(s, bStart);                                  // brake zone only while it's still ahead of you
    setCornerLines(need && b0 < c.sStart - 3 ? C.slice(route, b0, c.sStart) : null, s < c.sEnd - 3 ? C.slice(route, Math.max(s, c.sStart), c.sEnd) : null);
  }
  const id = keyOf(c);
  if (need && s >= bStart - v0 * 3 && s < c.sStart && !said.has(id)) { // a few seconds before you need to brake
    said.add(id);
    say(`${C.cornerWords(c)}, slow to ${adv}.`, { urgent: true });
  }
}

function sayEta() {
  if (!nav) return;
  const r = nav.route, remain = Math.max(0, r.total - nav.s), secs = r.duration * remain / Math.max(1, r.total);
  say(`${cap(C.fmtDur(secs).say)} to go, ${C.fmtDist(remain, S.units).say}. Arriving around ${clock(Date.now() + secs * 1000)}.`, { force: true });
}

/* route preference pill: one tap flips fastest / shortest (and reroutes if driving) */
function syncRoutePill() { $('prefBtn').textContent = nav && nav.evade ? 'New way' : (nav ? nav.route.pref : S.route) === 'shortest' ? 'Shortest' : 'Fastest'; }
$('prefBtn').onclick = async () => {
  if (nav && nav.evade) { evade('new'); return; }
  S.route = (nav ? nav.route.pref : S.route) === 'shortest' ? 'fastest' : 'shortest'; save(); syncSettings();
  if (nav && pos) {
    toast(S.route === 'shortest' ? 'Switching to the shortest route…' : 'Switching to the fastest route…');
    try { const dest = nav.dest, route = await fetchRoute(pos, dest, S.route); if (sim) startSim(route, dest); else startNav(route, dest); }
    catch (e) { toast('Couldn’t switch route, check your connection'); S.route = nav.route.pref; save(); syncSettings(); }
  } else if (options) showOptions(false);
  else toast(S.route === 'shortest' ? 'Routes will take the shortest distance' : 'Routes will be the fastest');
};

/* ---------- sheets + tabs ---------- */
const X = '<button class="x" aria-label="Close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
document.querySelectorAll('.sheet').forEach(s => s.insertAdjacentHTML('afterbegin', X));
function openSheet(id, noScrim) {
  closeSheets(true);
  $(id).classList.add('on'); if (!noScrim) $('scrim').classList.add('on');
  if (id === 'routesSheet') {
    const moving = speedMs * 3.6 > 10;
    $('q').disabled = moving; $('movingNote').style.display = moving ? 'block' : 'none';
    $('resultsLabel').style.display = 'none'; $('results').innerHTML = ''; renderRecents();
    $('fuelChip').textContent = S.fuel === 'ev' ? 'EV charging' : 'Fuel';
  }
}
function closeSheets(keepTab) {
  document.querySelectorAll('.sheet.on').forEach(s => s.classList.remove('on'));
  $('scrim').classList.remove('on'); $('q').blur();
}
function dismiss() { closeSheets(); if (pendingRoute && !nav) endNav(true); }
$('scrim').onclick = dismiss;
document.querySelectorAll('.sheet .x').forEach(g => g.onclick = dismiss);
$('gear').onclick = () => openSheet('profileSheet');
$('searchBar').onclick = () => openSheet('routesSheet');
$('tripMain').onclick = () => sayEta();
$('endBtn').onclick = () => { endNav(); if (Rec && Rec.on) recStop(); };

$('searchForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('q').value.trim(); if (!q) return;
  const cmd = C.parseCommand(q);
  $('resultsLabel').style.display = 'block'; $('resultsLabel').textContent = 'Searching…'; $('results').innerHTML = '';
  try { showResults(await geocode(cmd.intent === 'navigate' ? cmd.query : q), 'Results'); }
  catch (err) { showResults([], 'Search failed, check your connection'); }
};
$('nearChips').onclick = async e => {
  const b = e.target.closest('[data-cat]'); if (!b) return;
  const cat = carCat(b.dataset.cat);
  $('resultsLabel').style.display = 'block'; $('resultsLabel').textContent = 'Looking nearby…'; $('results').innerHTML = '';
  try { showResults(await findNearby(cat), CAT[cat].label + ' nearby'); }
  catch (err) { showResults([], 'Couldn’t search nearby right now'); }
};
$('routesSheet').addEventListener('click', e => {
  const b = e.target.closest('.item[data-id]'); if (!b) return;
  const id = b.dataset.id, r = id[0] === 's' ? lastResults[+id.slice(1)] : recents[+id.slice(1)];
  if (r) prepareRoute(r, { allowCenter: true });
});
$('rsGo').onclick = () => { if (!pendingRoute) return; const { route, dest } = pendingRoute; closeSheets(); if (!pos) toast('Waiting for GPS…'); startNav(route, dest); };
$('rsSim').onclick = () => { if (!pendingRoute) return; const { route, dest } = pendingRoute; closeSheets(); startSim(route, dest); };

/* settings UI */
function syncSettings() {
  document.querySelectorAll('#prefSeg button').forEach(b => b.classList.toggle('on', b.dataset.r === S.route));
  $('tCorner').classList.toggle('on', S.corners); $('tHwy').classList.toggle('on', S.noHwy); $('tToll').classList.toggle('on', S.noToll); $('tFerry').classList.toggle('on', S.noFerry);
  syncRoutePill();
  $('tVoice').classList.toggle('on', S.voice); $('tWake').classList.toggle('on', S.wake); $('tRec').classList.toggle('on', S.rec); $('tAhead').classList.toggle('on', S.ahead); $('t3d').classList.toggle('on', S.tilt);
  document.querySelectorAll('#unitSeg button').forEach(b => b.classList.toggle('on', b.dataset.u === S.units));
  document.querySelectorAll('#cstyleSeg button').forEach(b => b.classList.toggle('on', b.dataset.c === S.cstyle));
  document.querySelectorAll('#tolSeg button').forEach(b => b.classList.toggle('on', +b.dataset.t === +S.tol));
  document.querySelectorAll('#fuelSeg button').forEach(b => b.classList.toggle('on', b.dataset.f === S.fuel));
  $('voicePick').value = S.voiceURI;
  updateSpeed(); renderIdle();
}
$('prefSeg').onclick = e => { const b = e.target.closest('[data-r]'); if (b) { S.route = b.dataset.r; save(); syncSettings(); } };
$('tHwy').onclick = () => { S.noHwy = !S.noHwy; save(); syncSettings(); };
$('tCorner').onclick = () => { S.corners = !S.corners; save(); syncSettings(); if (nav) { nav.corners = S.corners ? C.corners(nav.route, { style: S.cstyle }) : []; if (!S.corners) clearCorner(); } };
$('cstyleSeg').onclick = e => { const b = e.target.closest('[data-c]'); if (!b) return; S.cstyle = b.dataset.c; save(); syncSettings(); if (nav && S.corners) { nav.corners = C.corners(nav.route, { style: S.cstyle }); nav.camCorners = null; cornerShown = ''; } };
$('tToll').onclick = () => { S.noToll = !S.noToll; save(); syncSettings(); };
$('tFerry').onclick = () => { S.noFerry = !S.noFerry; save(); syncSettings(); };
$('voicePick').onchange = () => {
  S.voiceURI = $('voicePick').value; save(); say(`In 300 metres, turn left.`, { force: true });
  if (S.voiceURI === 'anime' && !jaVoices.length) toast('No Japanese voice on this phone yet: Android Settings \u203a Text-to-speech \u203a Google \u203a Install voice data \u203a Japanese');
};
$('tVoice').onclick = () => { S.voice = !S.voice; save(); syncSettings(); if (!S.voice && synth) synth.cancel(); };
$('t3d').onclick = () => { S.tilt = !S.tilt; save(); syncSettings(); moveMap(true); };
$('tRec').onclick = () => { S.rec = !S.rec; save(); syncSettings(); };
$('tAhead').onclick = () => { S.ahead = !S.ahead; save(); syncSettings(); roadTick(); };
$('tWake').onclick = () => { S.wake = !S.wake; save(); syncSettings(); wake(); };
$('unitSeg').onclick = e => { const b = e.target.closest('[data-u]'); if (b) { S.units = b.dataset.u; save(); syncSettings(); } };
$('tolSeg').onclick = e => { const b = e.target.closest('[data-t]'); if (b) { S.tol = +b.dataset.t; save(); syncSettings(); } };
$('fuelSeg').onclick = e => { const b = e.target.closest('[data-f]'); if (b) { S.fuel = b.dataset.f; save(); syncSettings(); } };

/* ---------- wake lock ---------- */
let lock = null;
async function wake() {
  try {
    if (S.wake && 'wakeLock' in navigator && document.visibilityState === 'visible') { if (!lock) { lock = await navigator.wakeLock.request('screen'); lock.onrelease = () => { lock = null; }; } }
    else if (lock) { await lock.release(); lock = null; }
  } catch (e) {}
}
document.addEventListener('visibilitychange', wake);

/* ---------- start ---------- */
$('startBtn').onclick = () => {
  $('start').classList.add('off');
  if (synth) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; synth.speak(u); } // iPhone only allows speech after a tap
  wake();
  if (!('geolocation' in navigator)) { toast('No GPS on this device'); return; }
  navigator.geolocation.watchPosition(
    g => onFix(g.coords.latitude, g.coords.longitude, g.coords.speed, g.coords.heading, g.coords.accuracy, false),
    err => { toast(err.code === 1 ? 'Location is off. Turn it on for this app in your phone settings.' : 'Waiting for GPS…'); },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 }
  );
};

initMap();
syncSettings(); renderRecents(); renderIdle();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
