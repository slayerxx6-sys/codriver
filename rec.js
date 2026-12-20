/* Codriver dashcam recorder.
   One video, saved on this phone only (nothing is uploaded anywhere):
   rear camera full frame, front camera picture-in-picture, sound, and an overlay with
   speed, limit, time, road, GPS position and a small heading-up map of the route ahead.
   Every second of video is also kept in this browser's storage while recording, so if the
   app is closed or crashes the recording can still be saved next time the app opens.
   A GPS log (CSV: time, lat, lon, speed, heading, limit, road) is saved alongside the video. */
(() => {
'use strict';

const limit = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('storage not answering')), ms))]);
/* ---------- small IndexedDB store for chunks (crash-safe) ---------- */
const DB = 'codriver-rec';
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('chunks', { autoIncrement: true }).createIndex('sid', 'sid'); d.createObjectStore('meta', { keyPath: 'sid' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction(store, mode); const out = fn(t.objectStore(store)); t.oncomplete = () => res(out && out.result !== undefined ? out.result : out); t.onerror = () => rej(t.error); });
}
const putChunk = (sid, blob) => tx('chunks', 'readwrite', s => s.add({ sid, blob }));
const putMeta = m => limit(tx('meta', 'readwrite', s => s.put(m)), 4000);
const allMeta = () => limit(tx('meta', 'readonly', s => s.getAll()), 4000);
async function chunksOf(sid) {
  const d = await limit(db(), 4000);
  return limit(new Promise((res, rej) => { const t = d.transaction('chunks', 'readonly'); const q = t.objectStore('chunks').index('sid').getAll(IDBKeyRange.only(sid)); q.onsuccess = () => res(q.result.map(c => c.blob)); q.onerror = () => rej(q.error); }), 8000);
}
async function wipe(sid) {
  const d = await db();
  await new Promise(res => {
    const t = d.transaction(['chunks', 'meta'], 'readwrite');
    const idx = t.objectStore('chunks').index('sid').openKeyCursor(IDBKeyRange.only(sid));
    idx.onsuccess = () => { const c = idx.result; if (c) { t.objectStore('chunks').delete(c.primaryKey); c.continue(); } };
    t.objectStore('meta').delete(sid);
    t.oncomplete = res; t.onerror = res;
  });
}

/* ---------- helpers ---------- */
const pad = n => String(n).padStart(2, '0');
const stamp = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
const clock = d => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
// formats to try, most reliable first; if one gives no video data the next is tried
function formats() {
  const ok = t => { try { return MediaRecorder.isTypeSupported(t); } catch (e) { return false; } };
  const list = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4;codecs=avc1,mp4a', 'video/mp4'].filter(ok).map(t => ({ t, audio: true }));
  list.push({ t: '', audio: true }, { t: ok('video/webm') ? 'video/webm' : '', audio: false }); // browser default, then without sound
  return list;
}
const extOf = t => t.startsWith('video/mp4') ? 'mp4' : 'webm';
async function cam(facing, audio) {
  const v = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
  try { return await navigator.mediaDevices.getUserMedia({ video: { ...v, facingMode: { exact: facing } }, audio }); }
  catch (e) { if (facing === 'user') throw e; return navigator.mediaDevices.getUserMedia({ video: { ...v, facingMode: facing }, audio }); }
}
function videoEl(stream) {
  const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = stream;
  v.play().catch(() => {}); return v;
}
const live = v => v && v.srcObject && v.readyState >= 2 && v.srcObject.getVideoTracks().some(t => t.readyState === 'live');

/* ---------- recorder ---------- */
window.Recorder = function (getState, ui) {
  let mem = [], memSid = null, D = {}, bytes = 0, rec = null, sid = null, type = '', canvas = null, ctx = null, rear = null, front = null, mic = null, draw = null, log = [], lastLog = 0, startedAt = 0, metaT = 0, streams = [];

  const step = t => { D.step = t; try { ui.step && ui.step(t); } catch (e) {} };

  // ask for a camera, but never wait forever: some phones never answer when a second camera is asked for
  function getCam(facing, audio, ms) {
    let late = false;
    return Promise.race([
      cam(facing, audio).then(s => { if (late) { s.getTracks().forEach(t => t.stop()); return null; } return s; }),
      new Promise((_, rej) => setTimeout(() => { late = true; rej(Object.assign(new Error('no answer after ' + ms / 1000 + ' s'), { name: 'Timeout' })); }, ms))
    ]);
  }

  async function openCams() {
    let rs = null, fs = null;
    step('Opening rear camera… (tap Allow if asked)');
    try { rs = await getCam('environment', true, 25000); }
    catch (e) { D.rearError = e.name + ': ' + e.message; if (e.name !== 'Timeout') { try { rs = await getCam('environment', false, 15000); } catch (e2) { D.rearError = e2.name + ': ' + e2.message; } } }
    if (!rs || !rs.getAudioTracks().length) {
      step('Opening microphone…');
      try { mic = await Promise.race([navigator.mediaDevices.getUserMedia({ audio: true }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10000))]); } catch (e) { D.micError = e.message; }
    }
    step('Opening front camera…');
    try { fs = await getCam('user', false, 5000); } catch (e) { D.frontError = e.name + ': ' + e.message; }
    // some phones can only run one camera at a time: opening the front one kills the rear one
    if (rs && fs) {
      await new Promise(res => setTimeout(res, 700));
      if (!rs.getVideoTracks().some(t => t.readyState === 'live')) {
        fs.getTracks().forEach(t => t.stop()); fs = null; D.frontError = 'phone can only use one camera at a time';
        step('Reopening rear camera…');
        try { rs = await getCam('environment', true, 10000); } catch (e) { rs = null; }
        ui.toast('This phone can only use one camera at a time, recording the rear camera');
      }
    }
    streams = [rs, fs, mic].filter(Boolean);
    rear = rs ? videoEl(rs) : null; front = fs ? videoEl(fs) : null;
    const audio = (rs && rs.getAudioTracks()[0]) || (mic && mic.getAudioTracks()[0]) || null;
    D.rear = !!rs; D.front = !!fs; D.sound = !!audio;
    return audio;
  }

  function size() {
    // canvas follows the rear camera's shape (portrait phone in a mount = portrait video), max 1280 on the long side
    let w = rear && rear.videoWidth ? rear.videoWidth : 720, h = rear && rear.videoHeight ? rear.videoHeight : 1280;
    const k = 1280 / Math.max(w, h); w = Math.round(w * k / 2) * 2; h = Math.round(h * k / 2) * 2;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  }

  function cover(v, x, y, w, h) {
    const vw = v.videoWidth, vh = v.videoHeight; if (!vw || !vh) return;
    const k = Math.max(w / vw, h / vh), sw = w / k, sh = h / k;
    ctx.drawImage(v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, x, y, w, h);
  }
  function rr(x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }

  function miniMap(st, x, y, s) {
    ctx.save(); rr(x, y, s, s, s * 0.08); ctx.fillStyle = 'rgba(8,16,32,.82)'; ctx.fill(); ctx.clip();
    const p = st.pos, cx = x + s / 2, cy = y + s * 0.62, m = s / 1400; // about 1.4 km across, heading-up, you a bit below centre
    if (p) {
      const kx = Math.cos(p[0] * Math.PI / 180) * 111320, ky = 110540, a = -(st.heading || 0) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
      const xy = q => { const dx = (q[1] - p[1]) * kx, dy = (q[0] - p[0]) * ky; return [cx + (dx * ca - dy * sa) * m, cy - (dx * sa + dy * ca) * m]; };
      // grid so it reads as a map even with no route
      ctx.strokeStyle = 'rgba(147,197,253,.08)'; ctx.lineWidth = 1;
      for (let g = -3; g <= 3; g++) { ctx.beginPath(); ctx.moveTo(x, cy + g * s / 6); ctx.lineTo(x + s, cy + g * s / 6); ctx.stroke(); ctx.beginPath(); ctx.moveTo(cx + g * s / 6, y); ctx.lineTo(cx + g * s / 6, y + s); ctx.stroke(); }
      const r = st.route;
      if (r && r.pts && r.pts.length > 1) {
        ctx.lineJoin = ctx.lineCap = 'round';
        ctx.strokeStyle = '#3b82f6'; ctx.lineWidth = s * 0.035; ctx.beginPath();
        r.pts.forEach((q, i) => { const [u, v] = xy(q); i ? ctx.lineTo(u, v) : ctx.moveTo(u, v); }); ctx.stroke();
        const end = r.pts[r.pts.length - 1], [ex, ey] = xy(end);
        if (ex > x && ex < x + s && ey > y && ey < y + s) { ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.arc(ex, ey, s * 0.03, 0, 7); ctx.fill(); }
      }
      // you
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = s * 0.012;
      ctx.beginPath(); ctx.moveTo(cx, cy - s * 0.05); ctx.lineTo(cx + s * 0.035, cy + s * 0.035); ctx.lineTo(cx, cy + s * 0.018); ctx.lineTo(cx - s * 0.035, cy + s * 0.035); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,.25)'; ctx.lineWidth = 2; rr(x, y, s, s, s * 0.08); ctx.stroke();
  }

  function frame() {
    const W = canvas.width, H = canvas.height, u = Math.min(W, H) / 720, st = getState(), now = new Date();
    ctx.fillStyle = '#050a14'; ctx.fillRect(0, 0, W, H);
    if (live(rear)) cover(rear, 0, 0, W, H);
    else { ctx.fillStyle = '#64748b'; ctx.font = `600 ${28 * u}px system-ui,sans-serif`; ctx.textAlign = 'center'; ctx.fillText('No rear camera', W / 2, H * 0.4); }
    // front camera, top right
    if (live(front)) {
      const fw = Math.round(Math.min(W, H) * 0.30), fh = Math.round(fw * (front.videoHeight / front.videoWidth || 1.33)), fx = W - fw - 18 * u, fy = 18 * u;
      ctx.save(); rr(fx, fy, fw, fh, 14 * u); ctx.clip(); cover(front, fx, fy, fw, fh); ctx.restore(); // not mirrored: true to life, like a dashcam
      ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = 3 * u; rr(fx, fy, fw, fh, 14 * u); ctx.stroke();
    }
    // REC + time, top left
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,.55)'; rr(18 * u, 18 * u, 330 * u, 44 * u, 22 * u); ctx.fill();
    ctx.fillStyle = now.getSeconds() % 2 ? '#ef4444' : '#7f1d1d'; ctx.beginPath(); ctx.arc(42 * u, 40 * u, 9 * u, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = `600 ${20 * u}px system-ui,sans-serif`; ctx.fillText(clock(now), 60 * u, 41 * u);
    // bottom panel: speed, limit, road, position; mini map bottom right
    const ms = Math.round(Math.min(W, H) * 0.34), mx = W - ms - 18 * u, my = H - ms - 18 * u;
    const ph = 150 * u, py = H - ph - 18 * u, pw = mx - 36 * u;
    ctx.fillStyle = 'rgba(0,0,0,.55)'; rr(18 * u, py, pw, ph, 18 * u); ctx.fill();
    const mph = st.units === 'mph', spd = Math.round((st.speedMs || 0) * (mph ? 2.23694 : 3.6));
    ctx.fillStyle = '#fff'; ctx.font = `700 ${72 * u}px system-ui,sans-serif`; ctx.textBaseline = 'alphabetic';
    ctx.fillText(String(spd), 36 * u, py + 82 * u);
    const sw = ctx.measureText(String(spd)).width;
    ctx.font = `600 ${22 * u}px system-ui,sans-serif`; ctx.fillStyle = '#cbd5e1'; ctx.fillText(mph ? 'mph' : 'km/h', 42 * u + sw, py + 82 * u);
    if (st.limit) {
      const lx = 42 * u + sw + ctx.measureText(mph ? 'mph' : 'km/h').width + 40 * u, ly = py + 58 * u, lr = 30 * u;
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(lx, ly, lr, 0, 7); ctx.fill();
      ctx.strokeStyle = '#dc2626'; ctx.lineWidth = 7 * u; ctx.beginPath(); ctx.arc(lx, ly, lr - 3.5 * u, 0, 7); ctx.stroke();
      ctx.fillStyle = '#111'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = `700 ${24 * u}px system-ui,sans-serif`; ctx.fillText(String(st.limit), lx, ly + u); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    }
    ctx.fillStyle = '#93c5fd'; ctx.font = `600 ${21 * u}px system-ui,sans-serif`;
    const road = st.road || (st.dest ? 'To ' + st.dest : '');
    if (road) ctx.fillText(road.length > 34 ? road.slice(0, 33) + '…' : road, 36 * u, py + 112 * u);
    ctx.fillStyle = '#94a3b8'; ctx.font = `500 ${17 * u}px system-ui,sans-serif`;
    if (st.pos) ctx.fillText(`${st.pos[0].toFixed(5)}, ${st.pos[1].toFixed(5)}${st.heading != null ? '  ' + Math.round(st.heading) + '°' : ''}`, 36 * u, py + 138 * u);
    miniMap(st, mx, my, ms);
    // GPS log, once a second
    if (st.pos && Date.now() - lastLog >= 1000) {
      lastLog = Date.now();
      log.push([now.toISOString(), st.pos[0].toFixed(6), st.pos[1].toFixed(6), ((st.speedMs || 0) * 3.6).toFixed(1), st.heading != null ? Math.round(st.heading) : '', st.limitKmh || '', '"' + String(st.road || '').replace(/"/g, "'") + '"'].join(','));
    }
    if (Date.now() - metaT > 10000) { metaT = Date.now(); meta().catch(() => {}); }
  }

  const meta = extra => putMeta(Object.assign({ sid, type, started: startedAt, log, bytes, ended: Date.now(), exported: false }, extra));

  async function start() {
    if (rec) return true;
    if (!navigator.mediaDevices || !window.MediaRecorder) { ui.toast('Recording isn\u2019t supported on this browser'); return false; }
    D = { secure: window.isSecureContext, standalone: matchMedia('(display-mode: standalone)').matches };
    sid = 'r' + Date.now(); startedAt = Date.now(); log = []; lastLog = 0; metaT = 0; bytes = 0;
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {} // ask the phone not to clear app storage
    ui.state('starting');
    const audio = await openCams();
    step('Starting recorder…');
    canvas = document.createElement('canvas'); ctx = canvas.getContext('2d');
    // kept in the page (invisible): some Android phones don't produce video frames from a canvas that isn't
    canvas.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1';
    document.body.appendChild(canvas);
    if (rear) await new Promise(r => { if (rear.readyState >= 1) r(); else { rear.onloadedmetadata = r; setTimeout(r, 1500); } });
    size(); frame();
    draw = setInterval(() => { try { size(); frame(); } catch (e) {} }, 1000 / 24); // draw before recording so frames are flowing
    const out = canvas.captureStream(24);
    const my = sid; mem = []; memSid = my; D.tried = [];
    const fmts = formats();
    const begin = i => {
      const f = fmts[i], s = new MediaStream(out.getVideoTracks());
      if (f.audio && audio) s.addTrack(audio);
      let r;
      try { r = new MediaRecorder(s, f.t ? { mimeType: f.t, videoBitsPerSecond: 2500000 } : { videoBitsPerSecond: 2500000 }); }
      catch (e) { D.tried.push((f.t || 'default') + ': ' + e.name); return i + 1 < fmts.length ? begin(i + 1) : null; }
      type = r.mimeType || f.t || 'video/webm'; D.type = type + (f.audio && audio ? '' : ' (no sound)');
      r.onerror = e => { D.error = (e.error && (e.error.name + ': ' + e.error.message)) || 'recorder error'; };
      r.ondataavailable = e => { if (rec !== r && !r.__stopping) return; if (e.data && e.data.size) { bytes += e.data.size; D.chunks = (D.chunks || 0) + 1; D.bytes = bytes; mem.push(e.data);
        putChunk(my, e.data).then(() => { D.stored = (D.stored || 0) + 1; }).catch(err => { D.dbError = String(err && (err.name || err.message) || err); }); } };
      try { r.start(1000); } catch (e) { D.tried.push(type + ': ' + e.name); return i + 1 < fmts.length ? begin(i + 1) : null; }
      rec = r;
      // watchdog: no video data after 4 s means this format doesn't work on this phone, try the next one
      setTimeout(() => {
        if (rec !== r || bytes > 0) return;
        D.tried.push(type + ': no data');
        try { r.ondataavailable = null; r.stop(); } catch (e) {}
        if (i + 1 < fmts.length) { step('Trying another video format\u2026'); begin(i + 1); }
        else { D.error = 'this phone gave no video data in any format'; ui.toast('Recording isn\u2019t working on this phone'); }
      }, 4000);
      return r;
    };
    if (!begin(0)) { clearInterval(draw); draw = null; ui.state('off'); D.error = 'no video format works on this phone'; return false; }
    meta().catch(e => { D.dbError = e.message; });
    step('Recording');
    ui.state('on', { rear: !!rear, front: !!front, sound: !!audio });
    return true;
  }

  async function stop() {
    if (!rec) return null;
    const r = rec, id = sid; r.__stopping = true; rec = null;
    ui.state('saving');
    try {
      step('Finishing video\u2026');
      await new Promise(res => { r.onstop = res; setTimeout(res, 3000); try { r.stop(); } catch (e) { res(); } });
      clearInterval(draw); draw = null;
      streams.forEach(s => s.getTracks().forEach(t => t.stop())); streams = []; rear = front = mic = null;
      if (canvas && canvas.parentNode) canvas.remove();
      await new Promise(res => setTimeout(res, 400)); // let the last chunk land in storage
      await meta({ done: true }).catch(() => {});
    } finally { sid = null; ui.state('off'); }
    return id;
  }

  /* ---------- recordings kept in the app until you save or delete them ---------- */
  async function list() {
    let ms = []; try { ms = await allMeta(); } catch (e) { D.dbError = D.dbError || String(e && (e.name || e.message)); }
    if (memSid && memSid !== sid && !ms.some(m => m.sid === memSid) && mem.length) ms.push({ sid: memSid, type, started: startedAt, ended: Date.now(), bytes, log, memOnly: true });
    return ms.filter(m => m.sid !== sid).sort((a, b) => b.started - a.started);
  }
  async function files(id) {
    let m = null; try { m = (await allMeta()).find(x => x.sid === id); } catch (e) {}
    if (!m && id === memSid) m = { sid: id, type, started: startedAt, log };
    if (!m) return null;
    let parts = []; try { parts = await chunksOf(id); } catch (e) {}
    if (id === memSid && mem.length > parts.length) parts = mem;
    const name = 'codriver_' + stamp(new Date(m.started));
    return { m, name,
      video: parts.length ? new File(parts, name + '.' + extOf(m.type), { type: (m.type || 'video/webm').split(';')[0] }) : null,
      csv: m.log && m.log.length ? new File(['time,lat,lon,speed_kmh,heading,limit,road\n' + m.log.join('\n') + '\n'], name + '_gps.csv', { type: 'text/csv' }) : null };
  }
  const mark = id => allMeta().then(ms => { const m = ms.find(x => x.sid === id); if (m) { m.exported = true; return putMeta(m); } }).catch(() => {});
  async function saveToPhone(id) {
    const f = await files(id); if (!f || !f.video) { ui.toast('This recording is empty'); return false; }
    D.saved = f.video.name + ' (' + Math.round(f.video.size / 1e5) / 10 + ' MB)';
    download(f.video, f.video.name);
    if (f.csv) setTimeout(() => download(f.csv, f.csv.name), 900);
    mark(id); return true;
  }
  async function share(id) {
    const f = await files(id); if (!f || !f.video) { ui.toast('This recording is empty'); return false; }
    const fs = [f.video].concat(f.csv ? [f.csv] : []);
    if (navigator.canShare && navigator.canShare({ files: fs })) {
      try { await navigator.share({ files: fs, title: 'Codriver recording' }); mark(id); return true; }
      catch (e) { if (e && e.name === 'AbortError') return false; }
    }
    return saveToPhone(id);
  }
  const remove = id => { if (id === memSid) { mem = []; memSid = null; } return wipe(id).catch(() => {}); };

  document.addEventListener('visibilitychange', () => { if (rec && document.visibilityState === 'hidden') { try { rec.requestData(); } catch (e) {} meta().catch(() => {}); } });

  return { diag: () => D, start, stop, list, files, saveToPhone, share, remove, get on() { return !!rec; } };
};
})();
