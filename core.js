/* Codriver core: pure helpers (no DOM). Loaded in the browser as a global, and by node for tests. */
(function (root) {
  const R = 6371000, D2R = Math.PI / 180;

  function dist(a, b) { // [lat,lon]
    const dLat = (b[0] - a[0]) * D2R, dLon = (b[1] - a[1]) * D2R;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * D2R) * Math.cos(b[0] * D2R) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function bearing(a, b) {
    const y = Math.sin((b[1] - a[1]) * D2R) * Math.cos(b[0] * D2R);
    const x = Math.cos(a[0] * D2R) * Math.sin(b[0] * D2R) - Math.sin(a[0] * D2R) * Math.cos(b[0] * D2R) * Math.cos((b[1] - a[1]) * D2R);
    return (Math.atan2(y, x) / D2R + 360) % 360;
  }
  function angDiff(a, b) { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }

  /* Route model: points [[lat,lon]], local xy projection, cumulative metres */
  function buildRoute(osrmRoute) {
    const pts = osrmRoute.geometry.coordinates.map(c => [c[1], c[0]]);
    const lat0 = pts[0][0], lon0 = pts[0][1], kx = Math.cos(lat0 * D2R) * 111320, ky = 110540;
    const xy = pts.map(p => [(p[1] - lon0) * kx, (p[0] - lat0) * ky]);
    const cum = [0];
    for (let i = 1; i < xy.length; i++) cum.push(cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
    const steps = [];
    osrmRoute.legs.forEach(l => l.steps.forEach(s => steps.push(s)));
    const route = { pts, xy, cum, total: cum[cum.length - 1], duration: osrmRoute.duration, distance: osrmRoute.distance, steps, lat0, lon0, kx, ky, hint: 0 };
    // along-route distance of each maneuver
    let j = 0;
    route.stepAlong = steps.map(s => {
      const ml = [s.maneuver.location[1], s.maneuver.location[0]];
      const m = toXY(route, ml);
      let best = Infinity, bj = j;
      for (let k = j; k < xy.length; k++) {
        const d = Math.hypot(xy[k][0] - m[0], xy[k][1] - m[1]);
        if (d < best) { best = d; bj = k; }
        if (best < 1 && d > 200) break;
      }
      j = bj;
      return cum[bj];
    });
    return route;
  }
  function toXY(route, p) { return [(p[1] - route.lon0) * route.kx, (p[0] - route.lat0) * route.ky]; }

  // Snap a position to the route. Returns {i, d (lateral m), s (along m)}
  function snap(route, p, full) {
    const q = toXY(route, p), xy = route.xy, n = xy.length;
    let lo = 0, hi = n - 2;
    if (!full) { lo = Math.max(0, route.hint - 40); hi = Math.min(n - 2, route.hint + 400); }
    let best = { d: Infinity, i: 0, s: 0 };
    for (let i = lo; i <= hi; i++) {
      const a = xy[i], b = xy[i + 1], vx = b[0] - a[0], vy = b[1] - a[1], L2 = vx * vx + vy * vy;
      let t = L2 ? ((q[0] - a[0]) * vx + (q[1] - a[1]) * vy) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = a[0] + t * vx, py = a[1] + t * vy, d = Math.hypot(q[0] - px, q[1] - py);
      if (d < best.d) best = { d, i, s: route.cum[i] + t * Math.sqrt(L2) };
    }
    if (!full && best.d > 80 && n > 2) return snap(route, p, true);
    route.hint = best.i;
    return best;
  }

  // Which step is next given along distance s
  function nextStepIndex(route, s) {
    for (let k = 1; k < route.steps.length; k++) if (route.stepAlong[k] > s + 3) return k;
    return route.steps.length - 1;
  }

  const ORD = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];
  function describe(step) {
    const m = step.maneuver, type = m.type, mod = m.modifier || 'straight';
    const side = mod.includes('left') ? 'left' : mod.includes('right') ? 'right' : '';
    let road = step.name || step.ref || '';
    if ((type === 'off ramp' || type === 'on ramp' || type === 'fork') && step.destinations) road = 'towards ' + step.destinations.split(',')[0];
    let verb, minor = false, icon = mod;
    const turnVerb = mod === 'uturn' ? 'make a U-turn' : mod === 'straight' ? 'continue straight'
      : mod.startsWith('slight') ? 'bear ' + side : mod.startsWith('sharp') ? 'turn sharp ' + side : 'turn ' + side;
    switch (type) {
      case 'depart': verb = 'head off'; minor = true; break;
      case 'arrive': verb = 'arrive at your destination'; icon = 'arrive'; break;
      case 'merge': verb = side ? 'merge ' + side : 'merge'; break;
      case 'on ramp': verb = side ? 'take the ramp on the ' + side : 'take the ramp'; break;
      case 'off ramp': verb = side ? 'take the exit on the ' + side : 'take the exit'; break;
      case 'fork': verb = side ? 'keep ' + side : 'keep straight'; break;
      case 'roundabout': case 'rotary': case 'roundabout turn':
        verb = m.exit ? 'at the roundabout, take the ' + (ORD[m.exit] || m.exit + 'th') + ' exit' : 'go through the roundabout';
        icon = 'roundabout'; break;
      case 'exit roundabout': case 'exit rotary': verb = 'exit the roundabout'; minor = true; break;
      case 'ferry': verb = 'board the ferry'; icon = 'straight'; break;
      case 'new name': case 'notification': verb = 'continue'; minor = true; icon = 'straight'; break;
      case 'continue': verb = turnVerb; minor = mod === 'straight'; break;
      default: verb = turnVerb; // turn, end of road, use lane
    }
    return { verb, road, minor, icon, type };
  }

  function parseMaxspeed(v) {
    if (!v) return null;
    v = String(v).trim().toLowerCase();
    const n = parseFloat(v);
    if (!isNaN(n)) return { kmh: v.includes('mph') ? Math.round(n * 1.609344) : Math.round(n), mph: v.includes('mph') ? n : null };
    if (/:urban/.test(v)) return { kmh: 50, mph: null };
    if (/:rural/.test(v)) return { kmh: 100, mph: null };
    if (/:motorway/.test(v)) return { kmh: 110, mph: null };
    if (/:living_street/.test(v)) return { kmh: 10, mph: null };
    return null;
  }

  // Choose the way the driver is most likely on, from Overpass "out tags geom"
  function pickWay(elements, p, heading) {
    let best = null, bestScore = Infinity;
    for (const w of elements || []) {
      if (!w.geometry || w.geometry.length < 2) continue;
      for (let i = 0; i < w.geometry.length - 1; i++) {
        const a = [w.geometry[i].lat, w.geometry[i].lon], b = [w.geometry[i + 1].lat, w.geometry[i + 1].lon];
        const d = pointSegDist(p, a, b);
        let pen = 0;
        if (heading != null) { const segB = bearing(a, b); const mis = Math.min(angDiff(segB, heading), angDiff((segB + 180) % 360, heading)); pen = mis / 90 * 25; }
        if (d + pen < bestScore) { bestScore = d + pen; best = w; }
      }
    }
    return best;
  }
  function pointSegDist(p, a, b) {
    const kx = Math.cos(p[0] * D2R) * 111320, ky = 110540;
    const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky, bx = (b[1] - p[1]) * kx, by = (b[0] - p[0]) * ky;
    const vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy;
    let t = L2 ? -(ax * vx + ay * vy) / L2 : 0; t = Math.max(0, Math.min(1, t));
    return Math.hypot(ax + t * vx, ay + t * vy);
  }

  /* Formatting */
  function fmtDist(m, units) {
    if (units === 'mph') {
      const mi = m / 1609.344;
      if (mi < 0.1) { const ft = Math.max(50, Math.round(m * 3.28084 / 50) * 50); return { n: String(ft), u: 'ft', say: ft + ' feet' }; }
      const v = mi < 10 ? mi.toFixed(1) : String(Math.round(mi));
      return { n: v, u: 'mi', say: v + (v === '1.0' ? ' mile' : ' miles') };
    }
    if (m < 1000) { const r = m < 100 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 50) * 50; if (r < 1000) return { n: String(r), u: 'm', say: r + ' metres' }; }
    const km = m / 1000, v = km < 10 ? km.toFixed(1) : String(Math.round(km));
    return { n: v, u: 'km', say: v + (v === '1.0' ? ' kilometre' : ' kilometres') };
  }
  function fmtDur(sec) {
    const min = Math.max(1, Math.round(sec / 60));
    if (min < 60) return { short: min + ' min', say: min + (min === 1 ? ' minute' : ' minutes') };
    const h = Math.floor(min / 60), mm = min % 60;
    return { short: h + ' h ' + (mm ? mm + ' min' : ''), say: h + (h === 1 ? ' hour' : ' hours') + (mm ? ' ' + mm + ' minutes' : '') };
  }

  /* Voice command parser → {intent, ...} */
  const CATS = [
    ['ev', /\b(ev|charg(er|ing)|supercharger|plug in)\b/],
    ['fuel', /\b(fuel|petrol|gas station|gas|servo|diesel|servos)\b/],
    ['coffee', /\b(coffee|cafe|café|latte|flat white)\b/],
    ['food', /\b(food|eat|hungry|maccas|mcdonald'?s|kfc|burger|lunch|dinner|breakfast|restaurant|drive.?thru)\b/],
    ['toilets', /\b(toilet|toilets|bathroom|loo|restroom|dunny)\b/],
    ['parking', /\b(parking|car park|park the car|carpark)\b/]
  ];
  const HAZ = [
    ['police', /\b(police|cops?|copper|booze bus|rbt|highway patrol)\b/],
    ['camera', /\b(speed camera|camera|red light camera)\b/],
    ['crash', /\b(crash|accident|collision|smash|prang)\b/],
    ['works', /\b(road ?works|construction|lane closed|works)\b/],
    ['traffic', /\b(traffic|jam|congestion|stand ?still|banked up)\b/],
    ['hazard', /\b(hazard|pothole|debris|animal|kangaroo|roo|object on the road|flood|flooding|something on the road)\b/]
  ];
  function parseCommand(raw) {
    const t = (raw || '').toLowerCase().replace(/[?.!,]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t) return { intent: 'none' };
    if (/\b(stop|cancel|end|exit|quit)\b.*\b(navigation|navigating|route|routing|guidance|trip|directions)\b/.test(t)) return { intent: 'end' };
    if (/\b(unmute|voice on|start talking|you can talk)\b/.test(t)) return { intent: 'unmute' };
    if (/\b(mute|be quiet|shut up|stop talking|quiet please|silence)\b/.test(t)) return { intent: 'mute' };
    const rep = /\b(report|there'?s an?|there is an?|there are|there'?s some|watch out|heads up|look out|mark)\b/.test(t);
    if (rep) for (const [k, re] of HAZ) if (re.test(t)) return { intent: 'report', hazard: k };
    if (/\b(find|nearest|closest|nearby|i need|need|where can i|where'?s the|where is the|stop for|looking for|get some|grab)\b/.test(t))
      for (const [k, re] of CATS) if (re.test(t)) return { intent: 'find', category: k };
    const nav = t.match(/\b(?:take me to|navigate to|directions to|drive to|go to|head to|get me to|let'?s go to|route to|take us to|i want to go to|how do i get to)\s+(?:the\s+)?(.+)$/);
    if (nav && nav[1].length > 1) return { intent: 'navigate', query: nav[1] };
    if (/\b(how long|how far|eta|time left|distance left|are we there|when (will|do|are) (we|i)|what time (will|do) (we|i)|arrive)\b/.test(t)) return { intent: 'eta' };
    if (/\b(speed limit|the limit|limit here)\b/.test(t)) return { intent: 'limit' };
    if (/\b(where am i|what road|which road|what street|where are we)\b/.test(t)) return { intent: 'where' };
    if (/\b(next turn|what'?s next|next instruction|where do i turn)\b/.test(t)) return { intent: 'next' };
    return { intent: 'chat', text: raw.trim() };
  }

  // Pull a JSON object out of an AI reply
  function extractJSON(text) {
    if (!text) return null;
    const a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(text.slice(a, b + 1)); } catch (e) { return null; }
  }

  /* Valhalla (supports shortest-distance routing) -> the OSRM-shaped route the rest of the app uses */
  function decode6(str) {
    const out = []; let i = 0, lat = 0, lon = 0;
    while (i < str.length) {
      for (const k of [0, 1]) {
        let b, shift = 0, res = 0;
        do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
        const d = (res & 1) ? ~(res >> 1) : (res >> 1);
        if (k === 0) lat += d; else lon += d;
      }
      out.push([lon / 1e6, lat / 1e6]);
    }
    return out;
  }
  const VT = {
    1: ['depart', 'straight'], 2: ['depart', 'right'], 3: ['depart', 'left'], 4: ['arrive', 'straight'], 5: ['arrive', 'right'], 6: ['arrive', 'left'],
    7: ['new name', 'straight'], 8: ['continue', 'straight'], 9: ['turn', 'slight right'], 10: ['turn', 'right'], 11: ['turn', 'sharp right'],
    12: ['turn', 'uturn'], 13: ['turn', 'uturn'], 14: ['turn', 'sharp left'], 15: ['turn', 'left'], 16: ['turn', 'slight left'],
    17: ['on ramp', 'straight'], 18: ['on ramp', 'right'], 19: ['on ramp', 'left'], 20: ['off ramp', 'right'], 21: ['off ramp', 'left'],
    22: ['fork', 'straight'], 23: ['fork', 'right'], 24: ['fork', 'left'], 25: ['merge', 'straight'], 37: ['merge', 'right'], 38: ['merge', 'left'],
    26: ['roundabout', 'straight'], 27: ['exit roundabout', 'straight'], 28: ['ferry', 'straight'], 29: ['notification', 'straight']
  };
  function fromValhalla(trip) {
    const coords = [], steps = [];
    trip.legs.forEach((leg, li) => {
      const pts = decode6(leg.shape), base = coords.length - (li ? 1 : 0);
      coords.push(...(li ? pts.slice(1) : pts));
      leg.maneuvers.forEach(m => {
        if (li && (m.type === 1 || m.type === 2 || m.type === 3)) return;
        const [type, modifier] = VT[m.type] || ['continue', 'straight'];
        const toward = m.sign && m.sign.exit_toward_elements && m.sign.exit_toward_elements.map(e => e.text).join(', ');
        steps.push({ name: (m.street_names && m.street_names[0]) || (m.begin_street_names && m.begin_street_names[0]) || '', destinations: toward || undefined,
          maneuver: { type, modifier, exit: m.roundabout_exit_count, location: coords[Math.min(coords.length - 1, base + m.begin_shape_index)] },
          distance: m.length * 1000, duration: m.time });
      });
    });
    return { geometry: { coordinates: coords }, distance: trip.summary.length * 1000, duration: trip.summary.time, legs: [{ steps }] };
  }

  /* Evade plan: a zig-zag of turn points heading away from the start (along the way you're facing) */
  function destPoint(p, brg, m) {
    const d = m / R, b = brg * D2R, la = p[0] * D2R, lo = p[1] * D2R;
    const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
    const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
    return [la2 / D2R, ((lo2 / D2R + 540) % 360) - 180];
  }
  function evadePlan(origin, heading, rnd = Math.random) {
    let base = heading == null ? rnd() * 360 : heading, side = rnd() < 0.5 ? 1 : -1, p = origin;
    const legs = [450 + rnd() * 250, 650 + rnd() * 300, 850 + rnd() * 350, 1100 + rnd() * 400, 1400 + rnd() * 500];
    const pts = [];
    for (const len of legs) {
      base = (base + (rnd() - 0.5) * 30 + 360) % 360;          // overall direction drifts a little
      const b = (base + side * (40 + rnd() * 30) + 360) % 360;   // then a hard left or right off it
      side = -side;                                              // zig, then zag
      p = destPoint(p, b, len); pts.push(p);
    }
    return pts;
  }
  // true if the route comes back near where it started (after leaving)
  function loopsBack(route, origin, near = 220, after = 500) {
    for (let i = 0; i < route.pts.length; i++) if (route.cum[i] > after && dist(route.pts[i], origin) < near) return true;
    return false;
  }

  /* ---------- corner speeds + brake zones ---------- */
  // position along the route at distance s (metres)
  // a plain line (no turn steps) that snap/pointAt/toXY work on: used to keep the arrow on the road
  function polyline(pts) {
    const lat0 = pts[0][0], lon0 = pts[0][1], kx = Math.cos(lat0 * D2R) * 111320, ky = 110540;
    const xy = pts.map(p => [(p[1] - lon0) * kx, (p[0] - lat0) * ky]), cum = [0];
    for (let i = 1; i < xy.length; i++) cum.push(cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
    return { pts, xy, cum, total: cum[cum.length - 1], lat0, lon0, kx, ky, hint: 0 };
  }
  // direction of the line at s (smoothed over +-d metres)
  function tangentAt(line, s, d = 6) { return bearing(pointAt(line, Math.max(0, s - d)), pointAt(line, Math.min(line.total, s + d))); }
  function pointAt(route, s) {
    const c = route.cum, p = route.pts;
    if (s <= 0) return p[0];
    if (s >= route.total) return p[p.length - 1];
    let lo = 0, hi = c.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] <= s) lo = m; else hi = m; }
    const t = (s - c[lo]) / ((c[hi] - c[lo]) || 1);
    return [p[lo][0] + (p[hi][0] - p[lo][0]) * t, p[lo][1] + (p[hi][1] - p[lo][1]) * t];
  }
  function slice(route, s0, s1) {
    const out = [pointAt(route, s0)];
    for (let i = 0; i < route.cum.length; i++) if (route.cum[i] > s0 && route.cum[i] < s1) out.push(route.pts[i]);
    out.push(pointAt(route, s1));
    return out;
  }
  // radius of the circle through three local-xy points (Infinity when straight)
  function radius3(a, b, c) {
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]), ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
    const area2 = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    return area2 < 1e-6 ? Infinity : (ab * bc * ca) / (2 * area2);
  }
  // Corners along a route with a realistic advised speed.
  // Curvature comes from how much the road's heading changes over a 30 m window (robust to how
  // the road was drawn in the map data), so a sharp corner drawn with one node is still seen properly.
  // Speed: v = sqrt(a * R), where the sideways grip people actually use drops as speed rises
  // (tight slow corners ~0.4 g, fast sweepers ~0.2 g). style: 'relaxed' | 'normal' | 'spirited'.
  // Each corner: { sStart, sApex, sEnd, v (m/s), dir, R (m), turn (deg), sev 1-6 (1 = tightest), shape: 'tightens' | 'opens' | '', hairpin }
  const STYLE = { relaxed: 0.8, normal: 1, spirited: 1.25 };
  function latAcc(v, k) { return Math.max(1.8, Math.min(4.3, 4.3 - 0.075 * v)) * k; }
  function cornerSpeed(R, k, vMax) {
    if (!isFinite(R)) return vMax;
    let v = Math.sqrt(4.3 * k * R);
    for (let it = 0; it < 5; it++) v = Math.sqrt(latAcc(v, k) * R);
    return Math.min(vMax, v);
  }
  function corners(route, opts = {}) {
    const step = 5, win = opts.window || 30, k = STYLE[opts.style] || opts.k || 1, vMax = opts.vMax || 27.8;
    const n = Math.floor(route.total / step);
    if (n < 12) return [];
    const xy = [];
    for (let i = 0; i <= n; i++) xy.push(toXY(route, pointAt(route, i * step)));
    // skip the area around real junction turns, roundabouts, ramps, etc. (turn-by-turn handles those)
    const junction = [];
    route.steps.forEach((st, j) => { const d = describe(st); if (!d.minor && d.type !== 'arrive' && d.type !== 'depart' && !(d.type === 'continue' && d.icon === 'straight')) junction.push(route.stepAlong[j]); });
    const nearJunction = s => junction.some(j => Math.abs(j - s) < 35);
    // heading change at each point (+ = right, - = left)
    const hd = []; for (let i = 0; i < n; i++) hd.push(Math.atan2(xy[i + 1][0] - xy[i][0], xy[i + 1][1] - xy[i][1]));
    const dth = new Array(n + 1).fill(0);
    for (let i = 1; i < n; i++) { let d = hd[i] - hd[i - 1]; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; dth[i] = nearJunction(i * step) ? 0 : d; }
    // curvature over the window
    const h = Math.max(1, Math.round(win / step / 2)), kap = new Array(n + 1).fill(0);
    for (let i = 0; i <= n; i++) { let sum = 0; for (let j = Math.max(1, i - h); j <= Math.min(n - 1, i + h); j++) sum += dth[j]; kap[i] = sum / ((2 * h + 1) * step); }
    const v = kap.map(q => cornerSpeed(Math.abs(q) > 1e-5 ? 1 / Math.abs(q) : Infinity, k, vMax));
    const slow = vMax * 0.9, raw = [];
    for (let i = 0; i <= n; i++) {
      if (v[i] >= slow) continue;
      let j = i, apex = i; const sign = Math.sign(kap[i]);
      while (j + 1 <= n && v[j + 1] < slow && Math.sign(kap[j + 1]) === sign) { j++; if (v[j] < v[apex]) apex = j; }
      raw.push({ i, j, apex, sign });
      i = j;
    }
    // join pieces of the same bend that are split by a short straighter bit
    const merged = [];
    for (const c of raw) {
      const p = merged[merged.length - 1];
      if (p && p.sign === c.sign && (c.i - p.j) * step <= 40) { p.j = c.j; if (v[c.apex] < v[p.apex]) p.apex = c.apex; }
      else merged.push(Object.assign({}, c));
    }
    const out = [];
    for (const c of merged) {
      let turn = 0; for (let q = c.i; q <= c.j; q++) turn += dth[q];
      turn = Math.abs(turn) * 180 / Math.PI;
      if (turn < 12 && v[c.apex] > vMax * 0.6) continue;           // a wiggle, not a corner
      const vs = v[c.apex], kmh = vs * 3.6, len = (c.j - c.i) * step;
      // tightens / opens: compare the first and last third of the corner
      let shape = '';
      if (len >= 45) {
        const t = Math.max(1, Math.floor((c.j - c.i) / 3)), avg = (a, b) => { let s = 0; for (let q = a; q <= b; q++) s += Math.abs(kap[q]); return s / (b - a + 1); };
        const first = avg(c.i, c.i + t), last = avg(c.j - t, c.j);
        if (last > first * 1.45) shape = 'tightens'; else if (first > last * 1.45) shape = 'opens';
      }
      const sev = kmh < 25 ? 1 : kmh < 35 ? 2 : kmh < 45 ? 3 : kmh < 60 ? 4 : kmh < 75 ? 5 : 6;
      out.push({ sStart: c.i * step, sApex: c.apex * step, sEnd: c.j * step, v: vs, dir: c.sign < 0 ? 'left' : 'right',
        R: Math.round(1 / Math.max(1e-5, Math.abs(kap[c.apex]))), turn: Math.round(turn), sev, shape, hairpin: turn >= 140 && kmh < 30 });
    }
    // a corner that leads straight into another one
    for (let q = 0; q < out.length - 1; q++) if (out[q + 1].sStart - out[q].sEnd <= 60) out[q].into = out[q + 1].dir;
    return out;
  }
  /* ---------- free drive: follow the road you're on ---------- */
  // Road network from Overpass (way elements with nodes + geometry) -> lookup tables.
  function roadNet(elements, center) {
    const ways = new Map(), nodeWays = new Map();
    for (const w of elements || []) {
      if (w.type !== 'way' || !w.geometry || !w.nodes || w.geometry.length < 2 || w.geometry.length !== w.nodes.length) continue;
      const g = w.geometry.map(n => [n.lat, n.lon]);
      let a = 90, b = -90, c0 = 180, d = -180; for (const p of g) { a = Math.min(a, p[0]); b = Math.max(b, p[0]); c0 = Math.min(c0, p[1]); d = Math.max(d, p[1]); }
      ways.set(w.id, { id: w.id, tags: w.tags || {}, nodes: w.nodes, g, box: [a, b, c0, d] });
      w.nodes.forEach(n => { if (!nodeWays.has(n)) nodeWays.set(n, []); nodeWays.get(n).push(w.id); });
    }
    return { ways, nodeWays, center };
  }
  const RANK = { motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4, unclassified: 5, residential: 5, living_street: 6, service: 7 };
  const rankOf = t => { const h = (t.highway || '').replace('_link', ''); return (RANK[h] != null ? RANK[h] : 6) + (/_link$/.test(t.highway || '') ? 0.5 : 0); };
  const nameOf = t => t.name || t.ref || '';
  const isOneway = t => t.oneway === 'yes' || t.oneway === '1' || t.oneway === 'true' || t.highway === 'motorway' || t.junction === 'roundabout';
  // The road ahead from where you are, following the same street through intersections.
  // Returns { pts: [[lat,lon]...] starting at p, len, way } or null when you're not on a mapped road.
  function followRoad(net, p, hdg, maxLen = 1500) {
    if (!net || !p) return null;
    const pad = 0.0006; let best = null, bestScore = Infinity;
    for (const w of net.ways.values()) {
      const bx = w.box; if (p[0] < bx[0] - pad || p[0] > bx[1] + pad || p[1] < bx[2] - pad || p[1] > bx[3] + pad) continue;
      for (let i = 0; i < w.g.length - 1; i++) {
        const d = pointSegDist(p, w.g[i], w.g[i + 1]); if (d > 40) continue;
        let pen = 0;
        if (hdg != null) { const sb = bearing(w.g[i], w.g[i + 1]); pen = Math.min(angDiff(sb, hdg), isOneway(w.tags) ? 180 : angDiff((sb + 180) % 360, hdg)) / 90 * 25; }
        if (d + pen < bestScore) { bestScore = d + pen; best = { w, i }; }
      }
    }
    if (!best || bestScore > 45) return null;
    { // start exactly on the road, not at the (slightly off) GPS point
      const a = best.w.g[best.i], b = best.w.g[best.i + 1], kx = Math.cos(p[0] * D2R) * 111320, ky = 110540;
      const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky, vx = (b[1] - a[1]) * kx, vy = (b[0] - a[0]) * ky, L2 = vx * vx + vy * vy;
      const t = L2 ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / L2)) : 0;
      p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    let w = best.w, fwd = hdg == null ? true : angDiff(bearing(w.g[best.i], w.g[best.i + 1]), hdg) < 90;
    let idx = fwd ? best.i + 1 : best.i;          // next node to drive to
    const pts = [p], seen = new Set([w.id]); let len = 0, prevB = hdg;
    while (len < maxLen) {
      // drive along the current way
      while (idx >= 0 && idx < w.g.length && len < maxLen) {
        const q = w.g[idx], last = pts[pts.length - 1], d = dist(last, q);
        if (d > 0.5) { prevB = bearing(last, q); len += d; pts.push(q); }
        idx += fwd ? 1 : -1;
      }
      if (len >= maxLen) break;
      // end of this way: carry on along the most natural continuation (same street first, then straightest)
      const endNode = w.nodes[fwd ? w.nodes.length - 1 : 0], here = pts[pts.length - 1];
      let pick = null, pickScore = Infinity;
      for (const id of net.nodeWays.get(endNode) || []) {
        if (seen.has(id)) continue;
        const cw = net.ways.get(id), k = cw.nodes.indexOf(endNode);
        const opts = [];
        if (k < cw.nodes.length - 1) opts.push({ fw: true, next: k + 1 });
        if (k > 0 && !isOneway(cw.tags)) opts.push({ fw: false, next: k - 1 });
        for (const o of opts) {
          const turn = prevB == null ? 0 : angDiff(prevB, bearing(here, cw.g[o.next]));
          const same = nameOf(cw.tags) && nameOf(cw.tags) === nameOf(w.tags);
          if (turn > (same ? 75 : 50)) continue;
          const score = turn + (same ? 0 : 25) + Math.abs(rankOf(cw.tags) - rankOf(w.tags)) * 12;
          if (score < pickScore) { pickScore = score; pick = { cw, o }; }
        }
      }
      if (!pick) break;                              // dead end or a T-junction: the road you're on stops here
      w = pick.cw; fwd = pick.o.fw; idx = pick.o.next; seen.add(w.id);
    }
    return { pts, len, way: best.w };
  }

  // how a corner is described out loud
  function cornerWords(c) {
    const dir = c.dir === 'left' ? 'left' : 'right';
    const kind = c.hairpin ? 'Hairpin ' + dir : c.sev <= 2 ? 'Very sharp ' + dir : c.sev === 3 ? 'Sharp ' + dir : c.sev === 4 ? 'Medium ' + dir : 'Easy ' + dir;
    return kind + (c.shape === 'tightens' ? ', tightens' : c.shape === 'opens' ? ', opens' : '') + (c.into ? ', into ' + c.into : '');
  }
  // distance before the corner at which to start braking (reaction time + comfortable braking)
  function brakeDistance(v0, vc, decel = 2.5, react = 1.0) {
    if (v0 <= vc) return 0;
    return v0 * react + (v0 * v0 - vc * vc) / (2 * decel);
  }

  /* Display-only smoothing for drawn lines: rounds each bend without moving it more than maxCut metres
     (Chaikin corner cutting with a capped cut). Never used for navigation maths. */
  function smoothLine(pts, maxCut = 6, iters = 2) {
    if (!pts || pts.length < 3) return pts;
    let cur = pts;
    for (let it = 0; it < iters; it++) {
      const out = [cur[0]];
      for (let i = 0; i < cur.length - 1; i++) {
        const a = cur[i], b = cur[i + 1], L = dist(a, b);
        if (L < 0.5) continue;
        const f = Math.min(0.25, maxCut / L);
        if (i > 0) out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
        if (i < cur.length - 2) out.push([a[0] + (b[0] - a[0]) * (1 - f), a[1] + (b[1] - a[1]) * (1 - f)]);
      }
      out.push(cur[cur.length - 1]);
      cur = out;
    }
    return cur;
  }

  /* ---------- evade v2: always away ---------- */
  // Turn points on a fan ahead of you whose distance from the start keeps growing, weaving left and right.
  // origin = where Evade was first pressed, from = where you are now (same on the first press).
  function evadeWaypoints(from, heading, rnd = Math.random, origin = from, count = 5) {
    const base = heading == null ? rnd() * 360 : heading;
    const startR = dist(origin, from);
    const plan = count >= 5 ? [450, 900, 1450, 2100, 2800] : count >= 3 ? [600, 1400, 2400] : [3000];
    const radii = plan.map(r => startR + r + rnd() * 150);
    let side = rnd() < 0.5 ? 1 : -1;
    const awayB = startR > 100 ? bearing(origin, from) : base;     // keep heading away from the start
    const dir = startR > 100 ? (awayB + angDiffSigned(awayB, base) * 0.5 + 360) % 360 : base;
    return radii.map((r, i) => {
      const off = i === 0 ? side * (8 + rnd() * 12) : side * (22 + rnd() * 18); // gentle first leg, then weave 22-40 degrees
      side = -side;
      return destPoint(origin, (dir + off + 360) % 360, r);
    });
  }
  function angDiffSigned(a, b) { return ((b - a + 540) % 360) - 180; }
  // Half-disc behind you (as a closed [lon,lat] ring) so the router can't use any road back there.
  function wedgePolygon(at, heading, radius = 700, back = 60, steps = 10) {
    const c = destPoint(at, (heading + 180) % 360, back);           // pulled back a little so your own road stays open
    const ring = [];
    for (let k = 0; k <= steps; k++) ring.push(destPoint(c, (heading + 90 + 180 * k / steps) % 360, radius));
    ring.push(ring[0]);
    return ring.map(p => [p[1], p[0]]);
  }
  function inRing(p, ring) { // p [lat,lon], ring [[lon,lat]...]
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if (((yi > p[0]) !== (yj > p[0])) && (p[1] < (xj - xi) * (p[0] - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  // Does the route drive back over road it already used (out-and-back)? Samples every 15 m on a coarse grid.
  function selfOverlap(route, tol = 18, gap = 250, skip = 0) {
    const step = route.total > 20000 ? 30 : 15, seen = new Map(), cell = tol;
    for (let s = skip; s <= route.total; s += step) {
      const q = toXY(route, pointAt(route, s)), gx = Math.floor(q[0] / cell), gy = Math.floor(q[1] / cell);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const hit = seen.get((gx + dx) + ',' + (gy + dy));
        if (hit) for (const h of hit) if (s - h.s > gap && Math.hypot(h.x - q[0], h.y - q[1]) < tol) return true;
      }
      const k = gx + ',' + gy; if (!seen.has(k)) seen.set(k, []); seen.get(k).push({ s, x: q[0], y: q[1] });
    }
    return false;
  }
  // Furthest any planned turn point is from the route (a big number means the router snapped it to a far-off road).
  function waypointMiss(route, wps) {
    let worst = 0;
    for (const w of wps || []) {
      let best = Infinity;
      for (let i = 0; i < route.pts.length - 1; i++) best = Math.min(best, pointSegDist(w, route.pts[i], route.pts[i + 1]));
      worst = Math.max(worst, best);
    }
    return worst;
  }
  // Grade an escape route: it must keep getting further from where Evade was pressed.
  function evadeScore(route, origin, from = route.pts[0], wps) {
    const startR = dist(origin, from);
    let maxR = startR, backtrack = 0, minAfter = Infinity;
    for (let i = 0; i < route.pts.length; i++) {
      const r = dist(origin, route.pts[i]);
      if (r > maxR) maxR = r;
      backtrack = Math.max(backtrack, maxR - r);                   // biggest step back toward the start
      if (route.cum[i] > 300) minAfter = Math.min(minAfter, r - startR);
    }
    const endR = dist(origin, route.pts[route.pts.length - 1]);
    const gain = endR - startR;
    let uturns = 0, turns = 0;
    route.steps.forEach(st => { const m = st.maneuver || {}; if (m.modifier === 'uturn') uturns++; else if (m.type === 'turn' || m.type === 'end of road' || m.type === 'fork' || m.type === 'roundabout') turns++; });
    const detour = route.total / Math.max(1, gain);
    const overlap = selfOverlap(route), miss = waypointMiss(route, wps ? wps.slice(0, -1) : null);
    const ok = uturns === 0 && !overlap && miss < 300 && backtrack < 150 && minAfter > -50 && gain > 1500 && detour < 3;
    const sane = uturns === 0 && !overlap && backtrack < 300 && gain > 900 && detour < 4;   // acceptable only if nothing better exists
    const score = gain - backtrack * 4 - uturns * 2000 + Math.min(turns, 8) * 120 - Math.max(0, detour - 1.8) * 800 - (overlap ? 5000 : 0);
    return { ok, sane, score, gain, backtrack, uturns, turns, detour, overlap, miss };
  }

  /* ---------- escape far away (~100 km) ---------- */
  // Grade a long escape route: it has to keep heading away from where Evade was pressed.
  // The first couple of km may wiggle (getting out of your street onto a main road); after that it must not double back.
  function escapeScore(route, origin, from = route.pts[0], target = 100000) {
    const startR = dist(origin, from);
    let maxR = startR, backAfter = 0;
    for (let i = 0; i < route.pts.length; i++) {
      const r = dist(origin, route.pts[i]);
      if (r > maxR) maxR = r;
      if (route.cum[i] > 2000) backAfter = Math.max(backAfter, maxR - r);
    }
    const gain = dist(origin, route.pts[route.pts.length - 1]) - startR;
    const detour = route.total / Math.max(1, gain);
    const overlap = selfOverlap(route, 18, 400, 1500);              // drives back over its own road after leaving your area
    const ok = !overlap && backAfter < 1500 && gain > target * 0.4 && detour < 1.8;
    const sane = !overlap && backAfter < 3000 && gain > target * 0.15 && detour < 2.5;
    const score = gain - backAfter * 3 - Math.max(0, route.total - gain) * 0.6 - (overlap ? 1e6 : 0);
    return { ok, sane, score, gain, backAfter, detour, overlap };
  }
  const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
  const compassName = b => COMPASS[Math.round(((b % 360) + 360) % 360 / 45) % 8];
  // Police stations from Overpass, nearest first
  function policeList(elements, from) {
    return (elements || []).map(e => {
      const lat = e.lat != null ? e.lat : e.center && e.center.lat, lon = e.lon != null ? e.lon : e.center && e.center.lon, t = e.tags || {};
      return { name: t.name || t['official_name'] || 'Police station', sub: [t['addr:street'] && ((t['addr:housenumber'] || '') + ' ' + t['addr:street']).trim(), t['addr:suburb'] || t['addr:city']].filter(Boolean).join(', '), lat, lon };
    }).filter(p => p.lat != null && p.lon != null).sort((a, b) => dist(from, [a.lat, a.lon]) - dist(from, [b.lat, b.lon]));
  }

  root.Core = { escapeScore, compassName, policeList, selfOverlap, waypointMiss, evadeWaypoints, wedgePolygon, inRing, evadeScore, smoothLine, pointAt, slice, radius3, corners, brakeDistance, cornerWords, cornerSpeed, roadNet, followRoad, polyline, tangentAt, destPoint, evadePlan, loopsBack, decode6, fromValhalla, dist, bearing, angDiff, buildRoute, snap, nextStepIndex, describe, parseMaxspeed, pickWay, pointSegDist, fmtDist, fmtDur, parseCommand, extractJSON, toXY };
  if (typeof module !== 'undefined') module.exports = root.Core;
})(typeof window !== 'undefined' ? window : globalThis);
