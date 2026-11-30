const FEED_BASE = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/";
const FEEDS = [
  ["2.5_day", "Past day · M2.5+", 1],
  ["all_day", "Past day · all magnitudes", 1],
  ["2.5_week", "Past 7 days · M2.5+", 7],
  ["all_week", "Past 7 days · all magnitudes", 7],
  ["4.5_month", "Past 30 days · M4.5+", 30],
  ["2.5_month", "Past 30 days · M2.5+", 30],
  ["significant_month", "Past 30 days · significant", 30],
];
const DATA = "data/", DV = "?v=16";
const QUICK_MS = 60e3, FULL_MS = 15 * 60e3, MAX_BACKOFF = 10 * 60e3;
const HOUR_FEED = FEED_BASE + "all_hour.geojson";
const EMSC_WS = "wss://www.seismicportal.eu/standing_order/websocket";
const EMSC_FDSN = "https://www.seismicportal.eu/fdsnws/event/1/query";
const FEED_MIN = { "2.5_day": 2.5, all_day: -9, "2.5_week": 2.5, all_week: -9, "4.5_month": 4.5, "2.5_month": 2.5, significant_month: Infinity };
const ARRIVAL_MS = 14e3;
const ZOOM_MIN = 0.07, ZOOM_MAX = 5.2, ZOOM_HOME = 3.15, ZOOM_EVENT = 0.78;
const PLATE_STYLE = {
  SUB: ["Subduction zone", "#e2574c"], OCB: ["Oceanic convergent boundary", "#e0914f"],
  CCB: ["Continental collision zone", "#e0914f"], OSR: ["Oceanic spreading ridge", "#5fb0d8"],
  CRB: ["Continental rift", "#a48ad8"], OTF: ["Oceanic transform fault", "#d9cf8a"],
  CTF: ["Continental transform fault", "#d9cf8a"],
};
const MMI = ["", "I · Not felt", "II · Weak", "III · Weak", "IV · Light", "V · Moderate", "VI · Strong", "VII · Very strong", "VIII · Severe", "IX · Violent", "X · Extreme"];
const US = { CA: "California", NV: "Nevada", OR: "Oregon", WA: "Washington", UT: "Utah", MT: "Montana", ID: "Idaho", WY: "Wyoming", NM: "New Mexico", AZ: "Arizona", TX: "Texas", OK: "Oklahoma", KS: "Kansas", CO: "Colorado", TN: "Tennessee", MO: "Missouri", AR: "Arkansas", PR: "Puerto Rico" };
const CONTINENTS = [["NORTH AMERICA", -102, 47], ["SOUTH AMERICA", -60, -14], ["EUROPE", 15, 52], ["AFRICA", 20, 4], ["ASIA", 92, 45], ["OCEANIA", 134, -25], ["ANTARCTICA", 40, -80]];

const $ = (id) => document.getElementById(id);
const stage = $("world-stage"), canvas = $("globe"), qcanvas = $("quakes"), svg = $("globe-svg");
const list = $("event-list"), labels = $("labels"), hoverTip = $("hover");
const rad = Math.PI / 180;
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const magColor = (m) => m >= 6 ? "#b51e3b" : m >= 5 ? "#c94543" : m >= 4 ? "#e0704c" : "#d39c58";
const fmtTime = (t) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(t);
const fmtShort = (t) => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(t);
const ageText = (ms) => { const m = Math.max(0, Math.floor(ms / 60000)); return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`; };
const mmiText = (v) => v == null || isNaN(v) ? "—" : MMI[clamp(Math.round(v), 1, 10)];
const compass = (deg) => ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"][Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
const depthClass = (d) => d < 70 ? "Shallow" : d < 300 ? "Intermediate" : "Deep";

let events = [], shown = [], drawOrder = [], selected = null, minMag = 0, query = "";
let feedKey = FEEDS.some((f) => f[0] === localStorage.getItem("qc.feed")) ? localStorage.getItem("qc.feed") : "2.5_day";
let cursor = null, playing = 0, lastListRender = 0, tab = "events";
let centerLon = -25, centerLat = 15, zoom = ZOOM_HOME;
let raf = 0, flight = 0, drag = null, firstLoad = true, refreshing = false, lastLoaded = 0;
let usgs = [], emsc = new Map(), arrivals = new Map(), seen = new Set();
let nextQuickAt = 0, nextFullAt = 0, quickBusy = false, quickFails = 0, fullFails = 0, lastChecked = 0;
let pushState = "connecting", lastPush = 0, wsFails = 0, isLeader = false, soundOn = localStorage.getItem("qc.sound") === "1", audioCtx = null;
const bus = "BroadcastChannel" in window ? new BroadcastChannel("quakeciv-live") : null;
let mapCtx, qctx, land110 = [], land50 = null, land50Loading = false, plateSegs = [], plateNames = {}, countryLabels = [], cities = [];
const layers = { plates: true, countries: true, cities: true, shake: true, aft: true, hz: true, ll: true, ts: true };
const detailCache = new Map();
// ShakeMap / PAGER exposure lens
const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
const MMI_HEX = ["#ffffff", "#ffffff", "#bfccff", "#a0e6ff", "#80ffff", "#7aff93", "#ffff00", "#ffc800", "#ff9100", "#ff0000", "#c80000"];
const MMI_RGB = (() => {
  const base = MMI_HEX.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))), out = [];
  for (let i = 0; i <= 200; i++) { const v = i / 20, a = Math.min(9, Math.floor(v)), f = v - a; out.push(base[a].map((c, j) => Math.round(c + (base[a + 1][j] - c) * f))); }
  return out;
})();
const mmiHex = (v) => MMI_HEX[clamp(Math.round(v), 1, 10)];
const shakeCanvas = $("shake"), fieldCanvas = document.createElement("canvas");
let sctx, fctx, shake = null, pendingFit = null;
const shakeCache = new Map();
const fmtPop = (n) => n >= 1e9 ? (n / 1e9).toFixed(1) + "B" : n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(Math.round(n || 0));

// ---------- geometry ----------
function arcDegrees(lon1, lat1, lon2, lat2) {
  const a = Math.sin((lat2 - lat1) * rad / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(a))) / rad;
}
function bearing(lon1, lat1, lon2, lat2) {
  const y = Math.sin((lon2 - lon1) * rad) * Math.cos(lat2 * rad);
  const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos((lon2 - lon1) * rad);
  return Math.atan2(y, x) / rad;
}
let rotKey = "", sLon = 0, cLon = 1, sLat = 0, cLat = 1;
function project(lon, lat) {
  const key = centerLon + "," + centerLat;
  if (key !== rotKey) { rotKey = key; sLon = Math.sin(centerLon * rad); cLon = Math.cos(centerLon * rad); sLat = Math.sin(centerLat * rad); cLat = Math.cos(centerLat * rad); }
  const lo = lon * rad, la = lat * rad, cl = Math.cos(la);
  const p0 = cl * Math.sin(lo), p1 = Math.sin(la), p2 = cl * Math.cos(lo);
  const x = p0 * cLon - p2 * sLon, z = p0 * sLon + p2 * cLon;
  const R = radiusPx();
  return { x: stage.clientWidth * .5 + x * R, y: stage.clientHeight * .48 - (p1 * cLat - z * sLat) * R, visible: p1 * sLat + z * cLat > .02 };
}
const radiusPx = () => Math.min(stage.clientWidth, stage.clientHeight) * .31 * (ZOOM_HOME / zoom);
const magnification = () => ZOOM_HOME / zoom;
function destination(lon, lat, brg, km) {
  const d = km / 6371, b = brg * rad, la = lat * rad;
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  return [lon + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2)) / rad, la2 / rad];
}
function prepRings(rings) {
  return rings.map((ring) => {
    let sx = 0, sy = 0, sz = 0;
    for (const [lon, lat] of ring) { const c = Math.cos(lat * rad); sx += c * Math.cos(lon * rad); sy += c * Math.sin(lon * rad); sz += Math.sin(lat * rad); }
    const clon = Math.atan2(sy, sx) / rad, clat = Math.atan2(sz, Math.hypot(sx, sy)) / rad;
    let r = 0; for (const [lon, lat] of ring) r = Math.max(r, arcDegrees(clon, clat, lon, lat));
    return { ring, clon, clat, r };
  });
}
function pathFor(points, close) {
  let open = false, d = "", lx = 0, ly = 0;
  for (const [lon, lat] of points) {
    const p = project(lon, lat);
    if (!p.visible) { open = false; continue; }
    if (open && Math.abs(p.x - lx) + Math.abs(p.y - ly) < 1.4) continue;
    d += `${open ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    open = true; lx = p.x; ly = p.y;
  }
  return d && close ? d + "Z" : d;
}

// ---------- rendering ----------
function requestFrame() { if (!raf) raf = requestAnimationFrame(draw); }
function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  for (const c of [canvas, qcanvas, shakeCanvas, $("hud")]) { c.width = Math.round(stage.clientWidth * dpr); c.height = Math.round(stage.clientHeight * dpr); }
  requestFrame();
}
function draw() {
  raf = 0;
  const w = stage.clientWidth, h = stage.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
  mapCtx.setTransform(dpr, 0, 0, dpr, 0, 0); mapCtx.clearRect(0, 0, w, h);
  drawHalo(w, h);
  drawSvg(w, h);
  drawShake(w, h, dpr);
  drawTsunami(w, h);
  drawSentinels();
  drawLifelines();
  drawAftershocks();
  drawLabels();
  drawQuakes(performance.now());
  stage.classList.toggle("zoomed", zoom < 2);
  const lon = ((centerLon + 540) % 360) - 180;
  $("coordinates").textContent = `${Math.abs(centerLat).toFixed(1)}° ${centerLat >= 0 ? "N" : "S"} · ${Math.abs(lon).toFixed(1)}° ${lon >= 0 ? "E" : "W"} · ${magnification().toFixed(1)}×`;
}
function drawHalo(w, h) {
  const cx = w * .5, cy = h * .48, R = radiusPx();
  const halo = mapCtx.createRadialGradient(cx, cy, R * .7, cx, cy, R * 1.18);
  halo.addColorStop(0, "rgba(67,133,181,.34)"); halo.addColorStop(.72, "rgba(37,83,120,.2)"); halo.addColorStop(1, "rgba(20,56,85,0)");
  mapCtx.fillStyle = halo; mapCtx.beginPath(); mapCtx.arc(cx, cy, R * 1.18, 0, Math.PI * 2); mapCtx.fill();
}
function drawSvg(w, h) {
  const cx = w * .5, cy = h * .48, R = radiusPx(), k = magnification();
  if (k >= 1.9 && !land50) loadLand50();
  const land = k >= 1.9 && land50 ? land50 : land110;
  const view = Math.min(90, Math.asin(Math.min(1, Math.hypot(w, h) / 2 / R)) / rad + 2);
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  let grid = "";
  for (let lon = -180; lon < 180; lon += 15) grid += pathFor(Array.from({ length: 91 }, (_, i) => [lon, -90 + i * 2]));
  for (let lat = -75; lat <= 75; lat += 15) grid += pathFor(Array.from({ length: 121 }, (_, i) => [-180 + i * 3, lat]));
  let landD = "";
  for (const { ring, clon, clat, r } of land) if (arcDegrees(centerLon, centerLat, clon, clat) <= view + r) landD += pathFor(ring, true);
  let plates = "";
  if (layers.plates) {
    const byClass = {};
    for (const s of plateSegs) {
      const d = pathFor(s.p);
      if (d) byClass[s.c] = (byClass[s.c] || "") + d;
    }
    const width = clamp(1.1 + k * .35, 1.2, 2.8);
    for (const [c, d] of Object.entries(byClass)) {
      plates += `<path class="plate-path plate-${c}" d="${d}" stroke="${PLATE_STYLE[c]?.[1] || "#d9cf8a"}" stroke-width="${width}"${c === "SUB" ? ` stroke-dasharray="${(width * 4).toFixed(1)} ${(width * 1.6).toFixed(1)}"` : ""}/>`;
    }
  }
  svg.innerHTML = `<circle class="atmo-ring" cx="${cx}" cy="${cy}" r="${R + 10}"/>
    <defs><radialGradient id="ocean-g" cx="38%" cy="34%" r="75%"><stop offset="0" stop-color="#2d6585"/><stop offset=".55" stop-color="#123f5c"/><stop offset="1" stop-color="#061a2b"/></radialGradient>
    <radialGradient id="shade-g" cx="35%" cy="32%" r="80%"><stop offset="0" stop-color="#fff1c8" stop-opacity=".1"/><stop offset=".6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".45"/></radialGradient>
    <clipPath id="globe-clip"><circle cx="${cx}" cy="${cy}" r="${R - 1}"/></clipPath></defs>
    <circle class="ocean-disc" cx="${cx}" cy="${cy}" r="${R}" fill="url(#ocean-g)"/>
    <g clip-path="url(#globe-clip)"><path class="grid-path" d="${grid}"/><path class="country-path" d="${landD}"/>${plates}
    <circle cx="${cx}" cy="${cy}" r="${R}" fill="url(#shade-g)" pointer-events="none"/></g>
    <circle class="globe-rim" cx="${cx}" cy="${cy}" r="${R}"/>`;
}
let edgeF = 1;
function drawShake(w, h, dpr) {
  sctx.setTransform(dpr, 0, 0, dpr, 0, 0); sctx.clearRect(0, 0, w, h);
  if (!shake || !layers.shake || selected?.id !== shake.id) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, hidden = 0;
  for (const [lon, lat] of shake.sample ? shake.border : []) {
    const p = project(lon, lat);
    if (!p.visible) { hidden++; continue; }
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  if (hidden && hidden === shake.border.length && !project(...shake.center).visible) return;
  if (hidden) { x0 = 0; y0 = 0; x1 = w; y1 = h; }
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(w, Math.ceil(x1)); y1 = Math.min(h, Math.ceil(y1));
  const bw = x1 - x0, bh = y1 - y0;
  if (bw > 2 && bh > 2) {
    const step = Math.max(1, Math.sqrt(bw * bh / 120000)), iw = Math.ceil(bw / step), ih = Math.ceil(bh / step);
    if (fieldCanvas.width !== iw || fieldCanvas.height !== ih) { fieldCanvas.width = iw; fieldCanvas.height = ih; }
    fctx ||= fieldCanvas.getContext("2d");
    const img = fctx.createImageData(iw, ih), d = img.data, R = radiusPx(), cx = w * .5, cy = h * .48;
    const sLo = Math.sin(centerLon * rad), cLo = Math.cos(centerLon * rad), sLa = Math.sin(centerLat * rad), cLa = Math.cos(centerLat * rad);
    for (let j = 0; j < ih; j++) {
      const Y = (cy - (y0 + (j + .5) * step)) / R;
      for (let i = 0; i < iw; i++) {
        const X = (x0 + (i + .5) * step - cx) / R, d2 = 1 - X * X - Y * Y;
        if (d2 <= 0) continue;
        const D = Math.sqrt(d2), p1 = Y * cLa + D * sLa, z = -Y * sLa + D * cLa;
        edgeF = 1;
        const v = shake.sample(Math.atan2(X * cLo + z * sLo, -X * sLo + z * cLo) / rad, Math.asin(clamp(p1, -1, 1)) / rad);
        if (!(v >= 2.5)) continue;
        const c = MMI_RGB[Math.min(200, Math.round(v * 20))], o = (j * iw + i) * 4;
        d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2];
        d[o + 3] = 255 * clamp((v - 3.1) / 1.5, 0, 1) ** 1.5 * (.36 + .38 * clamp((v - 4) / 4, 0, 1)) * edgeF;
      }
    }
    fctx.putImageData(img, 0, 0);
    sctx.imageSmoothingEnabled = true;
    sctx.drawImage(fieldCanvas, 0, 0, iw, ih, x0, y0, iw * step, ih * step);
  }
  // isoseismal lines: official ShakeMap contours, or dashed rings for the estimate
  const est = shake.kind === "est", placed = [];
  sctx.lineJoin = sctx.lineCap = "round";
  for (const c of shake.contours) {
    const col = mmiHex(c.v);
    for (const line of c.lines) {
      sctx.beginPath(); let pen = false, best = null;
      for (let i = 0; i < line.length; i++) {
        const p = project(line[i][0], line[i][1]);
        if (!p.visible) { pen = false; continue; }
        pen ? sctx.lineTo(p.x, p.y) : sctx.moveTo(p.x, p.y); pen = true;
        if (i === Math.floor(line.length * (est ? .12 : .35))) best = p;
      }
      sctx.setLineDash(est ? [6, 5] : []);
      sctx.strokeStyle = "rgba(4,10,18,.6)"; sctx.lineWidth = 3.4; sctx.stroke();
      sctx.strokeStyle = col; sctx.lineWidth = 1.5; sctx.stroke();
      sctx.setLineDash([]);
      if (best && line.length >= (est ? 2 : 8) && placed.filter((q) => q[2] === c.v).length < 2 && placed.every(([x, y, v]) => Math.hypot(x - best.x, y - best.y) > (v === c.v ? 150 : 46))) {
        placed.push([best.x, best.y, c.v]);
        const t = ROMAN[Math.round(c.v)] + (est ? "?" : "");
        sctx.font = "600 10px 'Segoe UI', sans-serif";
        const tw = sctx.measureText(t).width + 8;
        sctx.fillStyle = "rgba(5,12,20,.88)"; sctx.fillRect(best.x - tw / 2, best.y - 8, tw, 16);
        sctx.strokeStyle = col; sctx.lineWidth = 1; sctx.strokeRect(best.x - tw / 2 + .5, best.y - 7.5, tw - 1, 15);
        sctx.fillStyle = col; sctx.textAlign = "center"; sctx.textBaseline = "middle"; sctx.fillText(t, best.x, best.y + .5);
      }
    }
  }
  if (est && shake.contours.length) {
    const top = shake.contours[0].lines[0], p = project(...top[0]);
    if (p.visible) {
      sctx.font = "600 9px 'Segoe UI', sans-serif"; sctx.textAlign = "center"; sctx.textBaseline = "bottom";
      sctx.fillStyle = "rgba(5,12,20,.85)"; const t = "ESTIMATED SHAKING · NOT USGS", tw = sctx.measureText(t).width + 10;
      sctx.fillRect(p.x - tw / 2, p.y - 20, tw, 15); sctx.fillStyle = "#f4fbff"; sctx.fillText(t, p.x, p.y - 7);
    }
  }
  // past damaging quakes PAGER compares against
  for (const q of shake.hist || []) {
    const p = project(q.lon, q.lat); if (!p.visible) continue;
    const r = clamp(3 + (q.mag - 5) * 2.4, 3, 12);
    sctx.strokeStyle = "rgba(220,214,200,.85)"; sctx.lineWidth = 1.3; sctx.setLineDash([2, 2]);
    sctx.beginPath(); sctx.arc(p.x, p.y, r, 0, Math.PI * 2); sctx.stroke(); sctx.setLineDash([]);
    sctx.font = "10px 'Segoe UI', sans-serif"; sctx.textAlign = "left"; sctx.textBaseline = "middle";
    sctx.fillStyle = "rgba(5,12,20,.75)"; const t = `${q.year} · M${q.mag.toFixed(1)}${q.deaths ? ` · ${fmtPop(q.deaths)} deaths` : ""}`;
    sctx.fillRect(p.x + r + 3, p.y - 7, sctx.measureText(t).width + 8, 14);
    sctx.fillStyle = "#ddd6c6"; sctx.fillText(t, p.x + r + 7, p.y);
  }
}
function drawQuakes(now) {
  const w = stage.clientWidth, h = stage.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
  qctx.setTransform(dpr, 0, 0, dpr, 0, 0); qctx.clearRect(0, 0, w, h);
  drawWaves();
  drawTsuFront();
  const t = cursorTime(), scale = clamp(Math.sqrt(magnification()) * .85, .85, 1.6);
  for (const e of drawOrder) {
    const [lon, lat, depth] = e.geometry.coordinates, m = e.properties.mag || 0;
    const p = project(lon, lat);
    e._vis = p.visible; if (!p.visible) continue;
    const r = clamp(1.6 + m * 1.45, 2, 15) * scale;
    e._x = p.x; e._y = p.y; e._r = r;
    const age = t - e.properties.time;
    if (age >= 0 && age < 3 * 3600e3) {
      const phase = ((now / 2400) + (e.properties.time % 997) / 997) % 1;
      qctx.strokeStyle = magColor(m); qctx.globalAlpha = (1 - phase) * .75; qctx.lineWidth = 1.4;
      qctx.beginPath(); qctx.arc(p.x, p.y, r * (1 + phase * 2.4), 0, Math.PI * 2); qctx.stroke();
    }
    qctx.globalAlpha = depth < 70 ? .95 : depth < 300 ? .74 : .52;
    qctx.fillStyle = magColor(m);
    qctx.beginPath(); qctx.arc(p.x, p.y, r, 0, Math.PI * 2); qctx.fill();
    if (e._prelim) {
      qctx.globalAlpha = 1; qctx.setLineDash([2.5, 2.5]); qctx.strokeStyle = "#f4fbff"; qctx.lineWidth = 1.4;
      qctx.beginPath(); qctx.arc(p.x, p.y, r + 2.5, 0, Math.PI * 2); qctx.stroke(); qctx.setLineDash([]);
    } else if (r > 3.2) { qctx.strokeStyle = "rgba(255,242,205,.85)"; qctx.lineWidth = 1; qctx.stroke(); }
    const arrived = arrivals.get(e.id);
    if (arrived && cursor == null) {
      const a = (Date.now() - arrived) / ARRIVAL_MS;
      if (a >= 1) arrivals.delete(e.id);
      else for (let i = 0; i < 3; i++) {
        const ph = (a * 3 + i / 3) % 1;
        qctx.globalAlpha = (1 - ph) * (1 - a) * .9; qctx.strokeStyle = i ? magColor(m) : "#fff4d6"; qctx.lineWidth = 2.2 - i * .5;
        qctx.beginPath(); qctx.arc(p.x, p.y, r + 4 + ph * (30 + m * 9), 0, Math.PI * 2); qctx.stroke();
      }
    }
  }
  qctx.globalAlpha = 1;
  drawHazards(now);
  drawWargame(now, scale);
  if (selected?._vis && (shown.includes(selected) || selected._sim)) {
    const { _x: x, _y: y, _r: r } = selected;
    qctx.strokeStyle = "#f0cf83"; qctx.lineWidth = 2.2;
    qctx.beginPath(); qctx.arc(x, y, r + 5, 0, Math.PI * 2); qctx.stroke();
    qctx.strokeStyle = "rgba(240,207,131,.35)"; qctx.lineWidth = 1;
    const pulse = (now / 1600) % 1;
    qctx.globalAlpha = 1 - pulse; qctx.beginPath(); qctx.arc(x, y, r + 6 + pulse * 26, 0, Math.PI * 2); qctx.stroke(); qctx.globalAlpha = 1;
  }
  hudFrame(now);
}
// ---------- v32: military HUD view (NVG / FLIR / TAC), drawn on its own canvas ----------
const HUD_MODES = ["off", "nvg", "flir", "tac"];
const HUD_INFO = { nvg: ["NVG", "#8dff9e", "night vision"], flir: ["FLIR", "#f2f2f2", "thermal, white-hot"], tac: ["TAC", "#ffb547", "tactical amber"] };
const hudParam = new URLSearchParams(location.search).get("hud");
let hudMode = HUD_MODES.includes(hudParam) ? hudParam : HUD_MODES.includes(localStorage.getItem("qc.hud")) ? localStorage.getItem("qc.hud") : "off";
let hudOnAt = -1e9, hudLockId = null, hudLockAt = 0, hudTopRef = null, hudTop = [];
function setHud(m) {
  hudMode = m; localStorage.setItem("qc.hud", m); hudOnAt = performance.now();
  if (m === "off") document.documentElement.removeAttribute("data-hud"); else document.documentElement.setAttribute("data-hud", m);
  const b = $("hud-toggle");
  b.setAttribute("aria-pressed", String(m !== "off"));
  b.textContent = m === "off" ? "◎ HUD" : `◎ HUD · ${HUD_INFO[m][0]}`;
  b.title = `Military HUD view (H) · ${m === "off" ? "off" : HUD_INFO[m][2]} · click to cycle Off → NVG → FLIR → TAC`;
  requestFrame();
}
const hudNext = () => setHud(HUD_MODES[(HUD_MODES.indexOf(hudMode) + 1) % HUD_MODES.length]);
$("hud-toggle").addEventListener("click", hudNext);
addEventListener("keydown", (e) => {
  if ((e.key !== "h" && e.key !== "H") || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target; if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  hudNext();
});
const hudLon = (d) => { d = ((d + 540) % 360) - 180; return Math.abs(d) < 0.05 || Math.abs(Math.abs(d) - 180) < 0.05 ? `${Math.round(Math.abs(d))}` : `${Math.abs(d).toFixed(Math.abs(d) % 1 ? 1 : 0)}${d < 0 ? "W" : "E"}`; };
const hudLL = (lat, lon) => `${Math.abs(lat).toFixed(2)}${lat >= 0 ? "N" : "S"} ${hudLon(+lon.toFixed(2))}`;
function hudBrackets(ctx, x, y, hw, hh, k) {
  ctx.beginPath();
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const px = x + sx * hw, py = y + sy * hh;
    ctx.moveTo(px - sx * k, py); ctx.lineTo(px, py); ctx.lineTo(px, py - sy * k);
  }
  ctx.stroke();
}
function hudFrame(now) {
  const c = $("hud"); if (!c) return;
  const ctx = c.getContext("2d");
  if (hudMode === "off") { if (c._on) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height); c._on = false; } return; }
  c._on = true;
  const w = stage.clientWidth, h = stage.clientHeight, dpr = c.width / Math.max(1, w);
  const col = HUD_INFO[hudMode][1], cx = w * .5, cy = h * .48, R = radiusPx(), mag = magnification();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1.2; ctx.shadowColor = "rgba(0,0,0,.95)"; ctx.shadowBlur = 4;
  ctx.font = "10.5px Consolas, 'Courier New', monospace"; ctx.textBaseline = "middle"; ctx.textAlign = "center";
  // frame corners
  ctx.globalAlpha = .7; hudBrackets(ctx, cx, h / 2, w / 2 - 10, h / 2 - 10, 38);
  // classification strip
  ctx.globalAlpha = .75; ctx.fillText("UNCLASSIFIED // OPEN-SOURCE DATA // QUAKECIV SEISMIC ISR", cx, 13);
  // ranging ring on the globe limb
  if (R < Math.max(w, h)) {
    ctx.globalAlpha = .28; ctx.beginPath(); ctx.arc(cx, cy, R + 6, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    for (let a = 0; a < 360; a += 5) { const t = a * rad, l = a % 30 ? 4 : 10; ctx.moveTo(cx + Math.cos(t) * (R + 6), cy + Math.sin(t) * (R + 6)); ctx.lineTo(cx + Math.cos(t) * (R + 6 + l), cy + Math.sin(t) * (R + 6 + l)); }
    ctx.stroke();
  }
  // centre reticle
  ctx.globalAlpha = .85; ctx.beginPath(); ctx.arc(cx, cy, 22, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath();
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(cx + dx * 30, cy + dy * 30); ctx.lineTo(cx + dx * 64, cy + dy * 64); }
  ctx.moveTo(cx - 2, cy); ctx.lineTo(cx + 2, cy); ctx.moveTo(cx, cy - 2); ctx.lineTo(cx, cy + 2);
  ctx.stroke();
  // heading tape: centre longitude
  const tw = clamp(w * .26, 220, 360), ty = 52, ppd = clamp(2.4 * mag, 2.4, 60);
  const minor = [1, 5, 10, 30].find((s) => s * ppd >= 9) || 30, major = { 1: 5, 5: 15, 10: 30, 30: 90 }[minor];
  ctx.globalAlpha = .85; ctx.beginPath(); ctx.moveTo(cx - tw / 2, ty); ctx.lineTo(cx + tw / 2, ty);
  const span = tw / 2 / ppd;
  for (let d = Math.ceil((centerLon - span) / minor) * minor; d <= centerLon + span; d += minor) {
    const x = cx + (d - centerLon) * ppd, big = ((d % major) + major) % major === 0;
    ctx.moveTo(x, ty); ctx.lineTo(x, ty - (big ? 9 : 4));
    if (big) ctx.fillText(hudLon(d), x, ty - 17);
  }
  ctx.stroke();
  ctx.beginPath(); ctx.moveTo(cx, ty + 3); ctx.lineTo(cx - 5, ty + 10); ctx.lineTo(cx + 5, ty + 10); ctx.closePath(); ctx.fill();
  ctx.strokeRect(cx - 34, ty + 13, 68, 16); ctx.fillText(hudLon(centerLon), cx, ty + 21.5);
  // altitude ladder (notional view altitude)
  const alt = 35786 / mag, lx = 34, K = 120;
  ctx.textAlign = "left"; ctx.globalAlpha = .8; ctx.beginPath(); ctx.moveTo(lx, cy - 110); ctx.lineTo(lx, cy + 110);
  for (const t of [100, 200, 500, 1e3, 2e3, 5e3, 1e4, 2e4, 5e4, 1e5]) {
    const y = cy - (Math.log10(t) - Math.log10(alt)) * K; if (Math.abs(y - cy) > 108) continue;
    ctx.moveTo(lx, y); ctx.lineTo(lx + 8, y); if (Math.abs(y - cy) > 12) ctx.fillText(t >= 1e3 ? `${t / 1e3}K` : `${t}`, lx + 12, y);
  }
  ctx.stroke();
  ctx.fillText("VIEW ALT KM", lx - 6, cy - 122);
  ctx.strokeRect(lx + 8, cy - 8, 58, 16); ctx.fillText(Math.round(alt).toLocaleString("en-US"), lx + 13, cy + .5);
  // tracking boxes on the strongest visible events
  if (hudTopRef !== shown) { hudTopRef = shown; hudTop = shown.filter((e) => !e._sim).slice().sort((a, b) => (b.properties.mag || 0) - (a.properties.mag || 0)).slice(0, 6); }
  ctx.globalAlpha = .7; ctx.lineWidth = 1;
  hudTop.forEach((e, i) => {
    if (!e._vis || e === selected) return;
    const b = (e._r || 4) + 7; ctx.strokeRect(e._x - b, e._y - b, b * 2, b * 2);
    ctx.fillText(`TK0${i + 1} M${(e.properties.mag || 0).toFixed(1)}`, e._x + b + 4, e._y - b + 4);
  });
  // target lock on the selection
  ctx.lineWidth = 1.5; ctx.globalAlpha = 1;
  if (selected?._vis && (shown.includes(selected) || selected._sim)) {
    if (hudLockId !== selected.id) { hudLockId = selected.id; hudLockAt = now; }
    const k = clamp((now - hudLockAt) / 450, 0, 1), e = selected, p = e.properties, [lon, lat, dep] = e.geometry.coordinates;
    const b = (e._r || 5) + 14 + (1 - k) * 46, x = e._x, y = e._y;
    hudBrackets(ctx, x, y, b, b, 9);
    ctx.beginPath(); ctx.moveTo(x - b - 8, y); ctx.lineTo(x - b + 3, y); ctx.moveTo(x + b - 3, y); ctx.lineTo(x + b + 8, y); ctx.moveTo(x, y - b - 8); ctx.lineTo(x, y - b + 3); ctx.moveTo(x, y + b - 3); ctx.lineTo(x, y + b + 8); ctx.stroke();
    const pd = Math.hypot(x - cx, y - cy);
    if (pd > 70) {
      ctx.globalAlpha = .45; ctx.setLineDash([4, 5]); ctx.beginPath();
      ctx.moveTo(cx + (x - cx) / pd * 30, cy + (y - cy) / pd * 30); ctx.lineTo(x - (x - cx) / pd * (b + 4), y - (y - cy) / pd * (b + 4)); ctx.stroke(); ctx.setLineDash([]);
      ctx.globalAlpha = .9; ctx.textAlign = "center";
      ctx.fillText(`RNG ${Math.round(arcDegrees(centerLon, centerLat, lon, lat) * 111.2).toLocaleString("en-US")} KM`, (cx + x) / 2, (cy + y) / 2 - 9);
    }
    const lines = [
      `${e._sim ? "SCENARIO" : "TGT"} ${k < 1 ? "ACQUIRING" : Math.floor(now / 500) % 2 ? "LOCK" : ""}`,
      `M${(p.mag || 0).toFixed(1)} ${String(p.magType || "").toUpperCase()}`,
      `DEPTH ${Math.round(dep)} KM`, hudLL(lat, lon),
      e._sim ? "HYPOTHETICAL" : `T+${ageText(Date.now() - p.time).toUpperCase()}`,
    ];
    const lw = 132, right = x + b + 14 + lw < w - 230, tx = right ? x + b + 14 : x - b - 14 - lw;
    ctx.globalAlpha = .6; ctx.shadowBlur = 0; ctx.fillStyle = "#000"; ctx.fillRect(tx - 6, y - b - 3, lw + 4, lines.length * 14 + 4); ctx.fillStyle = col; ctx.shadowBlur = 4;
    ctx.globalAlpha = 1; ctx.textAlign = "left";
    lines.forEach((t, i) => ctx.fillText(t, tx, y - b + 6 + i * 14));
  } else hudLockId = null;
  // telemetry strip above the timebar
  const d = new Date(), z = (n) => String(n).padStart(2, "0");
  ctx.globalAlpha = .85; ctx.textAlign = "center";
  ctx.fillText(`${z(d.getUTCHours())}:${z(d.getUTCMinutes())}:${z(d.getUTCSeconds())}Z  ·  CTR ${hudLL(centerLat, centerLon)}  ·  ${mag.toFixed(1)}×  ·  TRK ${shown.length}  ·  PUSH ${String(pushState).toUpperCase()}  ·  ${HUD_INFO[hudMode][0]}`, cx, h - 80);
  // boot sweep when the mode changes
  const bt = now - hudOnAt;
  if (bt < 1500) {
    const y = bt / 1500 * h; ctx.globalAlpha = .5 * (1 - bt / 1500); ctx.fillRect(0, y - 1, w, 2);
    ctx.globalAlpha = Math.floor(bt / 180) % 2 ? 1 : .35; ctx.font = "bold 13px Consolas, monospace";
    ctx.fillText(`HUD ONLINE · ${HUD_INFO[hudMode][0]} · ${HUD_INFO[hudMode][2].toUpperCase()}`, cx, cy + 92);
  }
  ctx.globalAlpha = 1; ctx.shadowBlur = 0;
}
let lastPulse = 0;function pulseLoop(now) {
  if (now - lastPulse > 33 && !raf) { lastPulse = now; drawQuakes(now); }
  requestAnimationFrame(pulseLoop);
}
function drawLabels() {
  const k = magnification(), boxes = [], out = [];
  const fits = (x, y, w, h) => {
    if (x < 4 || y < 4 || x + w > stage.clientWidth - 4 || y + h > stage.clientHeight - 4) return false;
    for (const b of boxes) if (x < b[0] + b[2] && x + w > b[0] && y < b[1] + b[3] && y + h > b[1]) return false;
    boxes.push([x, y, w, h]); return true;
  };
  if (selected && (shown.includes(selected) || selected._sim)) {
    const [lon, lat, depth] = selected.geometry.coordinates, p = project(lon, lat), m = selected.properties.mag || 0;
    if (p.visible) {
      const lift = shake && layers.shake && shake.id === selected.id;
      boxes.push(lift ? [p.x - 135, p.y - 160, 270, 76] : [p.x + 10, p.y - 32, 270, 64]);
      out.push(`<div class="callout${lift ? " lifted" : ""}" style="left:${p.x}px;top:${p.y}px"><b>M${m.toFixed(1)}</b><span>${esc(selected.properties.place || "Unspecified location")}</span><small>${depth.toFixed(0)} km deep · ${selected._sim ? "hypothetical scenario" : ageText(Date.now() - selected.properties.time) + " ago"}</small></div>`);
    }
  }
  if (shake && layers.shake && selected?.id === shake.id) {
    let n = 0;
    for (const c of shake.cities) {
      if (n >= (k < 2.4 ? 8 : 14)) break;
      const p = project(c.lon, c.lat); if (!p.visible) continue;
      const w = c.name.length * 6 + 34;
      if (!fits(p.x - 4, p.y - 9, w, 18)) continue;
      n++;
      out.push(`<span class="map-label shake-city${shake.kind === "est" ? " est" : ""}" style="left:${p.x}px;top:${p.y}px;--mc:${mmiHex(c.mmi)}"><i>${ROMAN[clamp(Math.round(c.mmi), 1, 10)]}</i>${esc(c.name)}</span>`);
    }
  }
  if (k < 1.45) for (const [name, lon, lat] of CONTINENTS) {
    const p = project(lon, lat); if (!p.visible) continue;
    const w = name.length * 7.6 + 12;
    if (fits(p.x - w / 2, p.y - 8, w, 16)) out.push(`<span class="map-label continent" style="left:${p.x}px;top:${p.y}px">${name}</span>`);
  }
  if (layers.countries && k >= 1.2) {
    const maxRank = 1.4 + k * 1.25;
    for (const c of countryLabels) {
      if (c.m > maxRank) continue;
      const p = project(c.x, c.y); if (!p.visible) continue;
      const w = c.n.length * 6.4 + 10;
      if (fits(p.x - w / 2, p.y - 7, w, 14)) out.push(`<span class="map-label country" style="left:${p.x}px;top:${p.y}px">${esc(c.n)}</span>`);
    }
  }
  if (layers.cities) {
    const limit = k < 1.4 ? 14 : k < 2.4 ? 45 : 140;
    let n = 0;
    for (const [name, , pop, , lon, lat] of cities) {
      if (n >= limit) break;
      const p = project(lon, lat); if (!p.visible) continue;
      const w = name.length * 5.6 + 14;
      if (!fits(p.x - 4, p.y - 7, w, 14)) continue;
      n++;
      out.push(`<span class="map-label city${pop > 5e6 ? " mega" : ""}" style="left:${p.x}px;top:${p.y}px">${esc(name)}</span>`);
    }
  }
  labels.innerHTML = out.join("");
}

// ---------- flight ----------
const ease = (t) => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
function stopFlight() { if (flight) cancelAnimationFrame(flight); flight = 0; }
function flyTo(lon, lat, targetZoom) {
  stopFlight();
  const s = { lon: centerLon, lat: centerLat, zoom };
  const dLon = ((lon - s.lon) % 360 + 540) % 360 - 180, dist = arcDegrees(s.lon, s.lat, lon, lat);
  const lift = clamp(dist / 40, 0, 2.6), duration = clamp(900 + dist * 11, 900, 2400), t0 = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - t0) / duration), e = ease(t);
    centerLon = s.lon + dLon * e; centerLat = s.lat + (lat - s.lat) * e;
    zoom = clamp(s.zoom + (targetZoom - s.zoom) * e + lift * Math.sin(Math.PI * t), ZOOM_MIN, ZOOM_MAX);
    draw();
    flight = t < 1 ? requestAnimationFrame(step) : 0;
    if (!flight) centerLon = ((centerLon + 540) % 360) - 180;
  };
  flight = requestAnimationFrame(step);
}

// ---------- filters & timeline ----------
const feedInfo = () => FEEDS.find((f) => f[0] === feedKey);
// "today" = rolling last 24 h for quakes, hazards and the timeline; "recent" = the whole feed window
const TODAY_MS = 864e5;
let scope = localStorage.getItem("qc.scope") === "recent" ? "recent" : "today";
const windowStart = () => Date.now() - (scope === "today" ? TODAY_MS : feedInfo()[2] * 864e5);
const hzInScope = (h) => scope !== "today" || h.current || h.to >= Date.now() - TODAY_MS;
const fmtDay = (t) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
function todayBrief() {
  if (scope !== "today") return "";
  const all = shown, n = all.length, top = n ? all.reduce((a, b) => (b.properties.mag || 0) > (a.properties.mag || 0) ? b : a) : null;
  const m6 = all.filter((e) => (e.properties.mag || 0) >= 6).length, tsu = all.filter((e) => e.properties.tsunami).length;
  const hz = hazards.filter((h) => hzInScope(h) && h.t !== "EQ"), hot = hz.filter((h) => h.alert !== "Green").length;
  return `<div class="today-brief">
    <p class="tb-head"><b>Today on Earth</b><span>Last 24 h · ${esc(feedInfo()[1].split("·")[1]?.trim() || "")}</span></p>
    <div class="tb-tiles">
      <div><b>${n}</b><span>quakes</span></div>
      ${top ? `<button data-id="${esc(top.id)}" title="Fly to the strongest quake today"><b style="color:${magColor(top.properties.mag)}">M${(top.properties.mag || 0).toFixed(1)}</b><span>${esc(regionOf(top.properties.place))}</span></button>` : `<div><b>—</b><span>strongest</span></div>`}
      <div><b class="${m6 ? "hot" : ""}">${m6}</b><span>M6+</span></div>
      <button data-go="hazards" title="Open today's hazards"><b class="${hot ? "hot" : ""}">${hz.length}</b><span>hazards${hot ? ` · ${hot} orange/red` : ""}</span></button>
      ${tsu ? `<div><b class="hot">${tsu}</b><span>tsunami flag${tsu > 1 ? "s" : ""}</span></div>` : ""}
    </div></div>`;
}
function setScope(s) {
  scope = s; localStorage.setItem("qc.scope", s);
  document.querySelectorAll("#scope-toggle button").forEach((b) => { const on = b.dataset.scope === s; b.classList.toggle("active", on); b.setAttribute("aria-pressed", on); });
  $("caption-title").textContent = s === "today" ? "Today on Earth" : "Earthquakes of consequence";
  if (playing) togglePlay();
  cursor = null; applyFilters(); requestFrame();
}
const cursorTime = () => cursor ?? Date.now();
function regionOf(place) {
  if (!place) return "Unspecified";
  const i = place.lastIndexOf(", ");
  const r = i >= 0 ? place.slice(i + 2).trim() : place.replace(/^.*\bof (the )?/i, "").trim();
  return US[r] || r;
}
function visibleEvent(e) {
  const p = e.properties, t = p.time;
  return (p.mag ?? 0) >= minMag && t <= cursorTime() && t >= windowStart() && (!query || (p.place || "").toLowerCase().includes(query));
}
function applyFilters(force = true) {
  shown = events.filter(visibleEvent);
  drawOrder = [...shown].sort((a, b) => (a.properties.mag || 0) - (b.properties.mag || 0));
  const mags = shown.map((e) => e.properties.mag || 0);
  $("event-count").textContent = shown.length;
  $("strongest").textContent = shown.length ? `M${Math.max(...mags).toFixed(1)}` : "—";
  $("deepest").textContent = shown.length ? Math.max(...shown.map((e) => e.geometry.coordinates[2] || 0)).toFixed(0) : "—";
  updateTimeLabel();
  const now = performance.now();
  if (force || now - lastListRender > 300) { lastListRender = now; tab === "events" ? renderList() : tab === "stats" ? renderStats() : renderHazards(); }
  requestFrame();
}
function updateTimeLabel() {
  const start = windowStart();
  $("time-slider").value = cursor == null ? 1000 : Math.round((cursor - start) / (Date.now() - start) * 1000);
  $("time-label").textContent = cursor == null ? `Live · ${shown.length}` : `${fmtShort(cursor)} · ${shown.length}`;
  $("time-label").classList.toggle("live", cursor == null);
}
function setCursorFromSlider(v) {
  const start = windowStart();
  cursor = v >= 1000 ? null : start + (v / 1000) * (Date.now() - start);
}
function togglePlay() {
  if (playing) { cancelAnimationFrame(playing); playing = 0; $("play").textContent = "▶"; applyFilters(); return; }
  const start = windowStart();
  if (cursor == null) cursor = start;
  $("play").textContent = "❚❚";
  let last = performance.now();
  const span = Date.now() - start, perMs = span / 16000;
  const step = (now) => {
    cursor += (now - last) * perMs; last = now;
    if (cursor >= Date.now()) { cursor = null; playing = 0; $("play").textContent = "▶"; applyFilters(); return; }
    applyFilters(false);
    playing = requestAnimationFrame(step);
  };
  playing = requestAnimationFrame(step);
}

// ---------- panel ----------
function renderList() {
  const rows = [...shown].sort((a, b) => b.properties.time - a.properties.time);
  const cap = 250, now = Date.now();
  list.innerHTML = todayBrief() + (rows.slice(0, cap).map((e) => `<button class="event-row ${selected?.id === e.id ? "selected" : ""} ${e._prelim ? "prelim" : ""} ${arrivals.has(e.id) ? "fresh" : ""}" data-id="${esc(e.id)}">
    <span class="event-mag" style="--row-color:${magColor(e.properties.mag)}">M${(e.properties.mag || 0).toFixed(1)}</span>
    <span><span class="event-place">${esc(e.properties.place || "Unspecified location")}</span><span class="event-meta">${e.geometry.coordinates[2].toFixed(1)} km deep · ${esc(e.properties.status)}${e._prelim ? " · EMSC" : ""}${e.properties.tsunami ? " · tsunami flag" : ""}${e.properties.alert ? ` · PAGER ${esc(e.properties.alert)}` : ""}${gdacsFor(e) ? ` · <b class="gd-tag" style="--hc:${HZ_ALERT[gdacsFor(e).alert]}">GDACS ${esc(gdacsFor(e).alert)}</b>` : ""}</span></span>
    <span class="event-age">${ageText(now - e.properties.time)}</span></button>`).join("")
    + (rows.length > cap ? `<p class="event-empty">Showing the latest ${cap} of ${rows.length}. Narrow with magnitude, region or the timeline.</p>` : "")
    || `<p class="event-empty">${scope === "today" ? "No quakes in this feed in the last 24 hours. Try Recent or a lower magnitude feed." : "No matching events in this window."}</p>`);
}
function bars(items, { color = "#c49a55", height = 70, labelEvery = 1 } = {}) {
  const max = Math.max(1, ...items.map((i) => i.v)), w = 100 / Math.max(1, items.length);
  return `<svg class="bars" viewBox="0 0 100 ${height + 14}" preserveAspectRatio="none">${items.map((it, i) => {
    const bh = (it.v / max) * height;
    return `<rect x="${(i * w + w * .12).toFixed(2)}" y="${(height - bh).toFixed(2)}" width="${(w * .76).toFixed(2)}" height="${bh.toFixed(2)}" fill="${it.c || color}"><title>${esc(it.t)}: ${it.v}</title></rect>`;
  }).join("")}</svg><div class="bar-labels">${items.map((it, i) => `<span>${i % labelEvery === 0 ? esc(it.l) : ""}</span>`).join("")}</div>`;
}
function renderStats() {
  const view = $("stats-view");
  if (!shown.length) { view.innerHTML = `<p class="event-empty">No events in this window.</p>`; return; }
  const energy = (m) => 10 ** (1.5 * m + 4.8);
  const total = shown.reduce((s, e) => s + energy(e.properties.mag || 0), 0);
  const top = shown.reduce((a, b) => (b.properties.mag || 0) > (a.properties.mag || 0) ? b : a);
  const share = energy(top.properties.mag || 0) / total * 100;
  const tj = total / 1e12;
  const mags = shown.map((e) => e.properties.mag || 0), lo = Math.floor(Math.min(...mags) * 2) / 2, hi = Math.max(...mags);
  const hist = [];
  for (let b = lo; b <= hi; b += .5) hist.push({ l: b.toFixed(1), t: `M${b.toFixed(1)}–${(b + .5).toFixed(1)}`, v: mags.filter((m) => m >= b && m < b + .5).length, c: magColor(b) });
  const depth = [["Shallow <70 km", (d) => d < 70], ["Intermediate 70–300", (d) => d >= 70 && d < 300], ["Deep ≥300 km", (d) => d >= 300]].map(([l, f]) => ({ l, n: shown.filter((e) => f(e.geometry.coordinates[2])).length }));
  const regions = new Map();
  for (const e of shown) { const r = regionOf(e.properties.place), o = regions.get(r) || { n: 0, max: 0 }; o.n++; o.max = Math.max(o.max, e.properties.mag || 0); regions.set(r, o); }
  const topRegions = [...regions].sort((a, b) => b[1].n - a[1].n).slice(0, 8), rmax = topRegions[0][1].n;
  const days = scope === "today" ? 1 : feedInfo()[2], bucket = days === 1 ? 3600e3 : 864e5, start = windowStart(), end = cursorTime();
  const timeline = [];
  for (let t = start; t < end; t += bucket) timeline.push({ l: days === 1 ? new Date(t).getHours() + "h" : new Date(t).getDate() + "", t: fmtShort(t), v: shown.filter((e) => e.properties.time >= t && e.properties.time < t + bucket).length });
  const strongest = [...shown].sort((a, b) => (b.properties.mag || 0) - (a.properties.mag || 0)).slice(0, 5);
  view.innerHTML = `
    <section><h4>Seismic energy released</h4><p class="stat-big">${tj >= 1000 ? (tj / 1000).toFixed(1) + " PJ" : tj >= 1 ? tj.toFixed(1) + " TJ" : (total / 1e9).toFixed(1) + " GJ"}</p>
      <p class="stat-note">The M${(top.properties.mag || 0).toFixed(1)} ${esc(regionOf(top.properties.place))} event alone is ${share.toFixed(0)}% of it. Each magnitude step releases ~32× more energy.</p></section>
    <section><h4>Magnitude distribution</h4>${bars(hist, { labelEvery: hist.length > 12 ? 2 : 1 })}</section>
    <section><h4>Depth</h4>${depth.map((d) => `<div class="hbar"><span>${d.l}</span><i style="width:${(d.n / shown.length * 100).toFixed(1)}%"></i><b>${d.n}</b></div>`).join("")}</section>
    <section><h4>Most active regions</h4>${topRegions.map(([r, o]) => `<button class="hbar region" data-region="${esc(r)}"><span>${esc(r)}</span><i style="width:${(o.n / rmax * 100).toFixed(1)}%"></i><b>${o.n}</b><em>max M${o.max.toFixed(1)}</em></button>`).join("")}</section>
    <section><h4>${days === 1 ? "Events per hour" : "Events per day"}</h4>${bars(timeline, { labelEvery: Math.ceil(timeline.length / 8) })}</section>
    <section><h4>Strongest in window</h4>${strongest.map((e) => `<button class="event-row" data-id="${esc(e.id)}"><span class="event-mag" style="--row-color:${magColor(e.properties.mag)}">M${(e.properties.mag || 0).toFixed(1)}</span><span><span class="event-place">${esc(e.properties.place)}</span><span class="event-meta">${esc(fmtTime(e.properties.time))}</span></span><span></span></button>`).join("")}</section>`;
}
function setTab(t) {
  tab = t;
  for (const [id, name] of [["tab-events", "events"], ["tab-stats", "stats"], ["tab-hazards", "hazards"]]) { $(id).classList.toggle("active", name === t); $(id).setAttribute("aria-selected", name === t); }
  list.hidden = t !== "events"; $("stats-view").hidden = t !== "stats"; $("hazard-view").hidden = t !== "hazards";
  t === "events" ? renderList() : t === "stats" ? renderStats() : renderHazards();
}

// ---------- event intelligence ----------
function nearestCities(lon, lat, n = 3) {
  return cities.map(([name, country, pop, , clon, clat]) => ({ name, country, pop, lon: clon, lat: clat, km: arcDegrees(lon, lat, clon, clat) * 111.195, dir: compass(bearing(clon, clat, lon, lat)) }))
    .sort((a, b) => a.km - b.km).slice(0, n);
}
function nearestBoundary(lon, lat) {
  let best = null;
  for (const s of plateSegs) for (const [plon, plat] of s.p) {
    const d = arcDegrees(lon, lat, plon, plat);
    if (!best || d < best.d) best = { d, s };
  }
  if (!best) return null;
  const [a, b] = best.s.b.split(/[-\\/]/);
  return { km: best.d * 111.195, type: PLATE_STYLE[best.s.c]?.[0] || "Plate boundary", v: best.s.v, plates: [plateNames[a] || a, plateNames[b] || b].filter(Boolean).join(" – ") };
}
function mechanism(rake) {
  const r = ((rake + 180) % 360 + 360) % 360 - 180;
  return r >= 45 && r <= 135 ? "Thrust (reverse) faulting" : r <= -45 && r >= -135 ? "Normal faulting" : "Strike-slip faulting";
}
function select(e, { fly = true } = {}) {
  if (!e) return;
  if (selected?.id !== e.id) { llSel = null; llFilter = ""; }
  selected = e; hzSel = null;
  if (e._sim) { const [lo, la, de] = e.geometry.coordinates; setEventUrl(null, `${lo.toFixed(3)},${la.toFixed(3)},${e.properties.mag.toFixed(1)},${de}${e._simName ? "," + e._simName : ""}`); }
  else setEventUrl(e._prelim ? null : e.id);
  const [lon, lat, depth] = e.geometry.coordinates, p = e.properties;
  if (fly) { flyTo(lon, lat, ZOOM_EVENT); pendingFit = e.id; } else pendingFit = null;
  const near = nearestCities(lon, lat), plate = nearestBoundary(lon, lat);
  $("detail").hidden = false;
  $("detail").innerHTML = `<button class="detail-close" id="detail-close" aria-label="Close and return to globe">×</button>
    <div class="auto-close" id="auto-close"${autoCloseAt ? "" : " hidden"}><i></i><span>Back to globe in <b>${Math.max(1, Math.ceil((autoCloseAt - Date.now()) / 1000))}s</b></span><button id="auto-keep">Keep open</button></div>
    <h3>${esc(p.place)}</h3><p>${esc(fmtTime(p.time))} · ${esc(p.status)} · ${esc(p.net?.toUpperCase())}</p>
    <div class="detail-grid">
      <div><b>M${(p.mag || 0).toFixed(1)}</b><span>Magnitude ${esc(p.magType || "")}</span></div>
      <div><b>${depth.toFixed(1)} km</b><span>${depthClass(depth)} depth</span></div>
      ${e._sim
        ? `<div><b>${fmtX(wgEnergy(p.mag))}×</b><span>Hiroshima energy</span></div><div><b>Scenario</b><span>Hypothetical · model only</span></div>`
        : e._prelim
        ? `<div><b>${esc(p.net)}</b><span>Reporting agency</span></div><div><b>${agoText(Date.now() - p.time)}</b><span>Detected · awaiting USGS</span></div>`
        : `<div><b>${p.sig ?? "—"}</b><span>USGS significance</span></div><div><b>${p.felt ?? 0}</b><span>"Did you feel it?" reports</span></div>`}
    </div>
    <div id="eyes" class="eyes"></div>
    ${e._prelim ? `<div class="flag prelim"><b>Preliminary · EMSC real-time</b><span>Pushed by the European-Mediterranean Seismological Centre (reported by ${esc(p.net)}) seconds to minutes after the event. Location and magnitude may change; it is replaced automatically when USGS publishes.</span></div>` : ""}
    ${p.tsunami ? `<div class="flag tsunami"><b>Tsunami flag set</b><span>USGS sets this for large oceanic events. It is not a warning; check <a href="https://www.tsunami.gov/" target="_blank" rel="noopener">tsunami.gov</a>.</span></div>` : ""}
    ${gdacsFor(e) ? `<div class="flag gdacs" style="--hc:${HZ_ALERT[gdacsFor(e).alert]}"><b>GDACS ${esc(gdacsFor(e).alert)} alert: ${esc(HZ_MEAN[gdacsFor(e).alert])}</b><span>Humanitarian-impact rating from the UN/EC Global Disaster Alert and Coordination System. ${gdacsFor(e).url.report ? `<a href="${esc(gdacsFor(e).url.report)}" target="_blank" rel="noopener">GDACS report</a>` : ""}</span></div>` : ""}
    <h4>Nearest cities</h4>
    <ul class="near">${near.map((c) => `<li><b>${c.km < 10 ? "<10" : c.km.toFixed(0)} km ${c.dir}</b> of ${esc(c.name)}, ${esc(c.country)}<span>pop. ${c.pop >= 1e6 ? (c.pop / 1e6).toFixed(1) + "M" : Math.round(c.pop / 1e3) + "k"}</span></li>`).join("")}</ul>
    ${plate ? `<h4>Tectonic setting</h4><p class="tect"><b>${plate.km < 15 ? "On" : "~" + plate.km.toFixed(0) + " km from"}</b> the ${esc(plate.plates)} boundary · ${esc(plate.type.toLowerCase())}${plate.v ? `, ~${plate.v.toFixed(0)} mm/yr relative motion` : ""}</p>` : ""}
    ${e._sim ? `<div id="wargame" class="wargame"></div>` : ""}
    <div id="exposure" class="exposure"></div>
    <div id="tsunami" class="tsunami"></div>
    <div id="lifelines" class="lifelines"></div>
    <div id="aftershock" class="aftershock"></div>
    <div id="waves" class="waves"></div>
    <div id="intel-remote" class="intel-remote">${e._prelim || e._sim ? "" : `<p class="muted">Loading USGS impact products…</p>`}</div>
    <p class="muted">${lat.toFixed(4)}°, ${lon.toFixed(4)}° · ${e._sim ? "wargame scenario" : esc(e.id)}</p>
    ${e._sim ? "" : `<a href="${esc(p.url)}" target="_blank" rel="noopener">${e._prelim ? "EMSC event page ↗" : "Official USGS event ↗"}</a>`}`;
  $("detail-close").addEventListener("click", resetView);
  $("auto-keep").addEventListener("click", cancelAutoClose);
  if (fly && !e._sim) armAutoClose();
  if (shake?.id !== e.id) shake = null;
  if (aft?.id !== e.id) aft = null;
  if (eyes?.key !== e.id || !$("eyes")?.childElementCount) eyesFor({ key: e.id, title: `M${(p.mag || 0).toFixed(1)} · ${p.place || ""}`, lon, lat, t0: p.time, t1: p.time, half: clamp(.8 * 1.5 ** ((p.mag || 5) - 5), .8, 5), camKm: Math.round(clamp(100 * 1.5 ** ((p.mag || 5) - 5), 100, 400)), z: 9, near: near[0], what: e._sim ? "scenario epicentre" : "epicentre", tab: e._sim ? "hires" : "day" });
  setupWaveFor(e);
  tsunamiFor(e);
  if (e._sim) wgBrief(e);
  if (e._prelim || e._sim) { setEstimate(e); loadAftershocks(e, null); } else { if (shake) renderExposure(); if (aft) renderAftershock(); loadRemoteDetail(e); }
  applyFilters();
  if (fly) list.querySelector(`[data-id="${CSS.escape(e.id)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}
async function loadRemoteDetail(e) {
  const key = e.id + ":" + e.properties.updated;
  try {
    let det = detailCache.get(key);
    if (!det) { const r = await fetch(e.properties.detail, { cache: "no-store" }); if (!r.ok) throw new Error(r.status); det = await r.json(); detailCache.set(key, det); }
    if (selected?.id !== e.id) return;
    const pr = det.properties.products || {}, first = (k) => pr[k]?.[0]?.properties || null, url = e.properties.url;
    const pager = first("losspager"), shake = first("shakemap"), dyfi = first("dyfi"), mt = first("moment-tensor");
    const items = [];
    if (pager?.alertlevel) items.push(`<div class="intel-item"><span>PAGER impact alert</span><b class="pager ${esc(pager.alertlevel)}">${esc(pager.alertlevel)}</b><small>Estimated fatalities &amp; losses tier</small></div>`);
    if (shake?.maxmmi) items.push(`<a class="intel-item" href="${esc(url)}/shakemap/intensity" target="_blank" rel="noopener"><span>ShakeMap peak intensity</span><b>${mmiText(+shake.maxmmi)}</b><small>Modified Mercalli (MMI) ↗</small></a>`);
    if (dyfi) items.push(`<a class="intel-item" href="${esc(url)}/dyfi/intensity" target="_blank" rel="noopener"><span>Felt reports</span><b>${esc(dyfi["num-responses"] ?? e.properties.felt ?? 0)}</b><small>Max reported ${mmiText(+dyfi.maxmmi)} ↗</small></a>`);
    if (mt && mt["nodal-plane-1-rake"] != null) items.push(`<div class="intel-item"><span>Fault mechanism</span><b>${mechanism(+mt["nodal-plane-1-rake"])}</b><small>Strike ${(+mt["nodal-plane-1-strike"]).toFixed(0)}° · dip ${(+mt["nodal-plane-1-dip"]).toFixed(0)}° · ${esc(mt["derived-magnitude-type"] || "")}</small></div>`);
    const products = Object.keys(pr).filter((k) => !["origin", "phase-data", "geoserve", "nearby-cities"].includes(k));
    $("intel-remote").innerHTML = (items.length ? `<h4>USGS impact products</h4><div class="intel-items">${items.join("")}</div>` : `<p class="muted">No ShakeMap, PAGER, felt-report or moment-tensor products have been published for this event yet.</p>`)
      + (products.length ? `<p class="muted">Available products: ${products.map(esc).join(", ")}</p>` : "");
    loadExposure(e, det); loadAftershocks(e, det);
  } catch (err) {
    if (selected?.id === e.id) { $("intel-remote").innerHTML = `<p class="muted">Extended USGS products unavailable right now.</p>`; if (!shake) setEstimate(e); loadAftershocks(e, null); }
  }
}

// ---------- v29 eyes on the epicentre: Esri hi-res chip, NASA VIIRS before/after swipe, night lights, Commons ground photos ----------
const EYES_DAY = ["VIIRS_NOAA20_CorrectedReflectance_TrueColor", "VIIRS_NOAA21_CorrectedReflectance_TrueColor", "MODIS_Aqua_CorrectedReflectance_TrueColor"];
const EYES_NIGHT = ["VIIRS_NOAA20_DayNightBand_At_Sensor_Radiance", "VIIRS_NOAA21_DayNightBand_At_Sensor_Radiance"];
const EYES_SAT = { VIIRS_NOAA20_CorrectedReflectance_TrueColor: "NOAA-20 VIIRS", VIIRS_NOAA21_CorrectedReflectance_TrueColor: "NOAA-21 VIIRS", MODIS_Aqua_CorrectedReflectance_TrueColor: "Aqua MODIS", VIIRS_NOAA20_DayNightBand_At_Sensor_Radiance: "NOAA-20 VIIRS Day/Night Band", VIIRS_NOAA21_DayNightBand_At_Sensor_Radiance: "NOAA-21 VIIRS Day/Night Band" };
const EYES_ZOOMS = [[6, "Region"], [9, "Area"], [12, "Town"], [15, "Street"]];
const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/";
const DAY_MS = 864e5, eyesCache = new Map();
let eyes = null;
const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
const dayStart = (t) => Math.floor(t / DAY_MS) * DAY_MS;
const fmtMD = (t) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
let eyesOpen = localStorage.getItem("qc.eyes") === "1";
const EYES_TABS = [["day", "Before / after"], ["night", "Night lights"], ["hires", "Hi-res"], ["photos", "Photos"], ["cams", "Cams"]];
const EYES_SHORT = { day: "◐ Sat", night: "☾ Night", hires: "⌖ Hi-res", photos: "▣ Photos", cams: "◉ Cams" };
const EYES_N = { photos: "ph", cams: "cam" };
const eyesCredit = `<p class="eyes-credit">Satellite: NASA GIBS / ESDIS (NOAA-20/21 VIIRS, Aqua MODIS) · Hi-res: Esri, Vantor, Earthstar Geographics, GIS User Community · Photos: Wikimedia Commons contributors, license per photo · Cams: USGS AshCam, Caltrans, NOAA NDBC, Wikidata, OpenStreetMap contributors</p>`;
function eyesFor(o) {
  eyes?.ctl.abort(); eyesLbClose();
  const el = $("eyes"); if (!el) { eyes = null; eyesPopHide(); return; }
  const prev = eyes?.key === o.key ? eyes : null;
  clearTimeout(eyes?.camT);
  eyes = { ...o, ctl: new AbortController(), tab: prev?.tab || o.tab || "day", z: prev?.z || o.z || 9, labels: prev ? prev.labels : true, x: prev?.x ?? 50, photos: null, cams: null };
  el.innerHTML = `<div class="eyes-launch"><span>Eyes on the ${esc(o.what || "epicentre")}</span><div class="eyes-lbtns">${EYES_TABS.map(([k]) => `<button data-eo="${k}">${EYES_SHORT[k]}${EYES_N[k] ? ` <i id="eyes-${EYES_N[k]}-n">…</i>` : ""}</button>`).join("")}</div></div>`;
  el.onclick = (ev) => { const b = ev.target.closest("[data-eo]"); if (b) eyesOpenPop(b.dataset.eo); };
  eyesPhotos(); eyesCams(false);
  eyesOpen ? eyesPopRender() : eyesPopHide();
  eyesSync();
}
function eyesSync() {
  $("eyes")?.querySelectorAll("[data-eo]").forEach((b) => b.classList.toggle("active", eyesOpen && eyes?.tab === b.dataset.eo));
  $("eyes-pop")?.querySelectorAll("[data-et]").forEach((b) => b.classList.toggle("active", eyes?.tab === b.dataset.et));
  const n = eyes?.photos ? String(eyes.photos.length) : eyes?.photosErr ? "–" : "…";
  document.querySelectorAll("#eyes-ph-n, #eyes-ph-n2").forEach((i) => { i.textContent = n; });
  const c = eyes?.cams ? String(eyes.cams.live.length + eyes.cams.links.length) + (eyes.cams.osm ? "" : "+") : "…";
  document.querySelectorAll("#eyes-cam-n, #eyes-cam-n2").forEach((i) => { i.textContent = c; });
}
function eyesOpenPop(t) {
  if (!eyes) return;
  if (eyesOpen && eyes.tab === t && $("eyes-pop") && !$("eyes-pop").hidden) return eyesClosePop();
  eyesOpen = true; localStorage.setItem("qc.eyes", "1"); cancelAutoClose();
  const same = !$("eyes-pop")?.hidden && $("eyes-stage");
  eyes.tab = t; same ? eyesTab(t) : eyesPopRender();
}
function eyesPopRender() {
  const E = eyes; if (!E) return;
  let pop = $("eyes-pop");
  if (!pop) {
    pop = document.createElement("div"); pop.id = "eyes-pop"; pop.className = "eyes-pop stage-ui"; $("world-stage").appendChild(pop);
    for (const ev of ["pointerdown", "wheel"]) pop.addEventListener(ev, () => bumpAutoClose(), { passive: true });
  }
  pop.hidden = false;
  pop.innerHTML = `<div class="ep-head"><div><span>Eyes on the ${esc(E.what || "epicentre")}</span><b>${esc(E.title || "")}</b></div><button class="ep-x" aria-label="Close imagery" title="Close imagery">×</button></div>
    <div class="eyes-tabs" role="tablist">${EYES_TABS.map(([k, l]) => `<button data-et="${k}">${l}${EYES_N[k] ? ` <i id="eyes-${EYES_N[k]}-n2">…</i>` : ""}</button>`).join("")}</div>
    <div class="eyes-stage" id="eyes-stage"></div>
    ${eyesCredit}`;
  pop.querySelector(".eyes-tabs").onclick = (ev) => { const b = ev.target.closest("[data-et]"); if (b) eyesTab(b.dataset.et); };
  pop.querySelector(".ep-x").onclick = eyesClosePop;
  eyesTab(E.tab);
}
function eyesPopHide() { clearTimeout(eyes?.camT); const pop = $("eyes-pop"); if (pop) { pop.hidden = true; pop.innerHTML = ""; } }
function eyesClosePop() { eyesOpen = false; localStorage.setItem("qc.eyes", "0"); eyesPopHide(); eyesSync(); }
function eyesTab(t) {
  if (!eyes) return;
  eyes.tab = t; eyesSync(); clearTimeout(eyes.camT);
  if (!$("eyes-stage")) return;
  t === "hires" ? eyesChip() : t === "photos" ? eyesPhotosRender() : t === "cams" ? (eyesCamsRender(), eyesCams(true)) : eyesSwipe(t);
}
function eyesBox(lon, lat, half) {
  const hl = Math.min(half / Math.max(.25, Math.cos(lat * Math.PI / 180)), 40);
  const la0 = clamp(lat - half, -89.9, 89.9), la1 = clamp(lat + half, -89.9, 89.9);
  let lo0 = lon - hl, lo1 = lon + hl;
  if (lo0 < -180) { lo1 -= lo0 + 180; lo0 = -180; } else if (lo1 > 180) { lo0 -= lo1 - 180; lo1 = 180; }
  return { bbox: [la0, lo0, la1, lo1].map((v) => v.toFixed(4)).join(","), fx: (lon - lo0) / (lo1 - lo0), fy: (la1 - lat) / (la1 - la0) };
}
const snapUrl = (layer, day, bbox, px, overlay) => `https://wvs.earthdata.nasa.gov/api/v1/snapshot?REQUEST=GetSnapshot&TIME=${day}&BBOX=${bbox}&CRS=EPSG:4326&LAYERS=${layer}${overlay ? ",Coastlines_15m" : ""}&WIDTH=${px}&HEIGHT=${px}&FORMAT=image/jpeg`;
async function snapScore(url, signal, cloudy) {
  const r = await fetch(url, { signal }); if (!r.ok) throw new Error(r.status);
  const blob = await r.blob(); if (blob.size < 300) return null;
  const bmp = await createImageBitmap(blob), c = document.createElement("canvas"); c.width = c.height = 48;
  const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(bmp, 0, 0, 48, 48);
  const d = g.getImageData(0, 0, 48, 48).data; let cloud = 0, none = 0, n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) { const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]); if (mx < 6) none++; else if (cloudy && mn > 165 && mx - mn < 32) cloud++; }
  if (none / n > .6) return null;
  return (cloudy ? cloud / n : 0) + 1.5 * none / n;
}
// Overpass ~13:30 local (day) / ~01:30 local (night); a day counts as "after" only if its pass follows the event.
const passAt = (day, lon, night) => day + ((night ? 1.5 : 13.5) - lon / 15) * 36e5;
async function eyesPick(layers, days, box, night, signal, latest) {
  for (const layer of layers) {
    const scored = await Promise.all(days.map(async (d) => { try { const s = await snapScore(snapUrl(layer, isoDay(d), box.bbox, 64), signal, !night && !latest); return s == null ? null : { d, s, layer }; } catch (err) { if (signal.aborted) throw err; return null; } }));
    const ok = scored.filter(Boolean).sort(latest ? (a, b) => (a.s > .3) - (b.s > .3) || b.d - a.d : (a, b) => a.s - b.s || a.d - b.d);
    if (ok.length) return ok[0];
  }
  return null;
}
async function eyesSwipe(mode) {
  const st = $("eyes-stage"), E = eyes; if (!st || !E) return;
  const night = mode === "night", key = `${E.key}:${mode}`, box = eyesBox(E.lon, E.lat, E.half);
  st.innerHTML = `<div class="eyes-swipe loading" style="--fx:${(box.fx * 100).toFixed(1)}%;--fy:${(box.fy * 100).toFixed(1)}%"><div class="eyes-spin"><i></i><span>Searching ${night ? "night passes" : "the least cloudy satellite passes"}…</span></div></div>`;
  try {
    let res = eyesCache.get(key);
    if (!res) {
      const now = Date.now(), d0 = dayStart(E.t0), lastDay = dayStart(Math.min(now - 3 * 36e5, (E.t1 || E.t0) + 4 * DAY_MS));
      const pre = (night ? [7, 8, 10] : [1, 2, 3, 5, 8]).map((k) => d0 - k * DAY_MS).filter((d) => passAt(d, E.lon, night) < E.t0);
      if (!pre.length) pre.push(d0 - 7 * DAY_MS);
      const postAll = [];
      for (let d = d0; d <= lastDay; d += DAY_MS) if (passAt(d, E.lon, night) > E.t0 && passAt(d, E.lon, night) < now - 3 * 36e5) postAll.push(d);
      const post = postAll.slice(-5);
      const [b, a] = await Promise.all([eyesPick(night ? EYES_NIGHT : EYES_DAY, pre, box, night, E.ctl.signal), post.length ? eyesPick(night ? EYES_NIGHT : EYES_DAY, post, box, night, E.ctl.signal, E.latest) : null]);
      res = { b, a, box, pending: !post.length };
      if (b || a) eyesCache.set(key, res);
    }
    if (eyes !== E || E.tab !== mode) return;
    eyesSwipeRender(st, res, night);
  } catch (err) {
    if (!E.ctl.signal.aborted && eyes === E) st.innerHTML = `<p class="muted">NASA imagery is unavailable right now. Try Hi-res.</p>`;
  }
}
function eyesSwipeHtml(res, night, px, big) {
  const { b, a, box } = res, km = Math.round(eyes.half * 2 * 111.2);
  const img = (p, cls) => p ? `<img class="${cls}" alt="" src="${snapUrl(p.layer, isoDay(p.d), box.bbox, px, !night)}">` : "";
  const after = a || null, sat = EYES_SAT[(after || b).layer];
  return `<div class="eyes-swipe${big ? " big" : ""}${after ? "" : " single"}" style="--x:${eyes.x}%;--fx:${(box.fx * 100).toFixed(1)}%;--fy:${(box.fy * 100).toFixed(1)}%">
      ${img(b, "eb")}${img(after, "ea")}<i class="eyes-x"></i>
      ${after ? `<span class="eyes-bar"></span><span class="eyes-knob">⇆</span>` : ""}
      ${b ? `<span class="eyes-tag l">Before · ${fmtMD(b.d)}</span>` : ""}
      <span class="eyes-tag r">${after ? `After · ${fmtMD(after.d)}` : res.pending ? "After · next pass pending" : "No clear after pass"}</span>
      ${big ? "" : `<button class="eyes-big" title="Expand">⤢</button>`}
    </div>
    <p class="eyes-cap">${esc(sat)} ${night ? "night radiance" : "true colour"} · ~${km} km across · ${night ? "city lights &amp; fires; compare for blackouts (moonlight &amp; cloud vary)" : eyes.latest ? "clearest before, latest after" : "least-cloudy pass chosen automatically"}${after ? " · drag to swipe" : ""}</p>`;
}
function eyesSwipeRender(st, res, night) {
  if (!res.b && !res.a) { st.innerHTML = `<p class="muted">No usable ${night ? "night" : "daytime"} passes were found for this window.</p>`; return; }
  st.innerHTML = eyesSwipeHtml(res, night, 640, false);
  bindSwipe(st.querySelector(".eyes-swipe"));
  st.querySelector(".eyes-big")?.addEventListener("click", () => { eyesLb(`<div class="eyes-lb-stage">${eyesSwipeHtml(res, night, 1400, true)}</div>`); bindSwipe($("eyes-lb").querySelector(".eyes-swipe")); });
}
function bindSwipe(sw) {
  if (!sw || sw.classList.contains("single")) return;
  let drag = false;
  const move = (x) => { const r = sw.getBoundingClientRect(); eyes && (eyes.x = clamp((x - r.left) / r.width * 100, 0, 100)); sw.style.setProperty("--x", (eyes?.x ?? 50) + "%"); };
  sw.addEventListener("pointerdown", (e) => { if (e.target.closest(".eyes-big")) return; drag = true; sw.setPointerCapture(e.pointerId); move(e.clientX); e.preventDefault(); });
  sw.addEventListener("pointermove", (e) => drag && move(e.clientX));
  sw.addEventListener("pointerup", () => { drag = false; });
}
function eyesChip() {
  const st = $("eyes-stage"), E = eyes; if (!st || !E) return;
  const z = E.z, n = 2 ** z, s = Math.sin(clamp(E.lat, -85, 85) * Math.PI / 180);
  const px = (E.lon + 180) / 360 * 256 * n, py = (.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 * n;
  const tx0 = Math.floor(px / 256) - 1, ty0 = Math.floor(py / 256) - 1, tiles = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
    const ty = ty0 + j, tx = ((tx0 + i) % n + n) % n; if (ty < 0 || ty >= n) continue;
    const pos = `left:${i * 256}px;top:${j * 256}px`;
    tiles.push(`<img style="${pos}" alt="" src="${ESRI}World_Imagery/MapServer/tile/${z}/${ty}/${tx}">`);
    if (E.labels) tiles.push(`<img class="lbl" style="${pos}" alt="" src="${ESRI}Reference/World_Boundaries_and_Places/MapServer/tile/${z}/${ty}/${tx}">`);
  }
  const mpp = 156543.03 * Math.cos(E.lat * Math.PI / 180) / n, bar = [10, 20, 50, 100, 200, 500, 1e3, 2e3, 5e3, 1e4, 2e4, 5e4, 1e5, 2e5].find((m) => m / mpp >= 60) || 2e5;
  st.innerHTML = `<div class="eyes-chip"><div class="eyes-tiles" style="left:calc(50% - ${(px - tx0 * 256).toFixed(0)}px);top:calc(50% - ${(py - ty0 * 256).toFixed(0)}px)">${tiles.join("")}</div>
      <i class="eyes-x"></i><span class="eyes-scale" style="width:${(bar / mpp).toFixed(0)}px">${bar >= 1e3 ? bar / 1e3 + " km" : bar + " m"}</span>
      <div class="eyes-zoom">${EYES_ZOOMS.map(([v, l]) => `<button data-z="${v}"${v === z ? ` class="active"` : ""}>${l}</button>`).join("")}<button data-lbl class="${E.labels ? "active" : ""}">Labels</button></div></div>
    <p class="eyes-cap">Esri World Imagery · composite of recent years, not live · use Before / after for this week</p>`;
  st.querySelector(".eyes-zoom").addEventListener("click", (ev) => { const b = ev.target.closest("button"); if (!b) return; if (b.dataset.z) E.z = +b.dataset.z; else E.labels = !E.labels; eyesChip(); });
}
async function eyesPhotos() {
  const E = eyes; if (!E) return;
  const q = (lat, lon) => fetch(`https://commons.wikimedia.org/w/api.php?action=query&generator=geosearch&ggscoord=${lat.toFixed(5)}|${lon.toFixed(5)}&ggsradius=10000&ggsnamespace=6&ggslimit=30&prop=imageinfo|coordinates&iiprop=url|mime|extmetadata&iiurlwidth=360&iiextmetadatafilter=Artist|LicenseShortName|DateTimeOriginal&format=json&origin=*`, { signal: E.ctl.signal }).then((r) => r.json()).then((j) => Object.values(j.query?.pages || {}));
  try {
    let list = eyesCache.get(E.key + ":ph");
    if (!list) {
      const spots = [[E.lat, E.lon]]; if (E.near && E.near.km > 8 && E.near.km < 120) spots.push([E.near.lat, E.near.lon]);
      const seen = new Set(); list = [];
      for (const pgs of await Promise.all(spots.map(([a, b]) => q(a, b).catch(() => [])))) for (const p of pgs) {
        const ii = p.imageinfo?.[0], c = p.coordinates?.[0];
        if (!ii || !c || seen.has(p.pageid) || !/^image\/(jpeg|png|webp)$/.test(ii.mime) || /\b(map|locator|diagram|logo|flag|coat of arms|chart|plan)\b/i.test(p.title)) continue;
        seen.add(p.pageid);
        const md = ii.extmetadata || {}, strip = (s) => (s || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
        list.push({ title: p.title.replace(/^File:/, "").replace(/\.[a-z]+$/i, "").replace(/[_]+/g, " "), thumb: ii.thumburl, big: ii.responsiveUrls?.["2"] || ii.thumburl, page: ii.descriptionurl,
          author: strip(md.Artist?.value).slice(0, 60) || "Unknown", lic: strip(md.LicenseShortName?.value) || "see file", date: strip(md.DateTimeOriginal?.value).slice(0, 10),
          km: arcDegrees(E.lon, E.lat, c.lon, c.lat) * 111.195 });
      }
      list.sort((a, b) => a.km - b.km); list = list.slice(0, 16); eyesCache.set(E.key + ":ph", list);
    }
    if (eyes !== E) return;
    E.photos = list;
  } catch (err) {
    if (E.ctl.signal.aborted || eyes !== E) return;
    E.photosErr = true;
  }
  eyesSync();
  if (E.tab === "photos") eyesPhotosRender();
}
function eyesPhotosRender() {
  const st = $("eyes-stage"), E = eyes; if (!st || !E) return;
  const list = E.photos;
  if (!list) { st.innerHTML = E.photosErr ? `<p class="muted">Wikimedia Commons is unavailable right now.</p>` : `<div class="eyes-swipe loading"><div class="eyes-spin"><i></i><span>Looking for ground photos…</span></div></div>`; return; }
  if (!list.length) { st.innerHTML = `<p class="muted eyes-none">No geotagged public photos within 10 km${E.near ? ` of the ${E.near.km > 8 ? "epicentre or " + esc(E.near.name) : "epicentre"}` : ""}. That is typical offshore.</p>`; return; }
  const nearCity = E.near && E.near.km > 8 && list.some((p) => p.km > 10) ? ` · around the ${esc(E.what || "epicentre")} &amp; ${esc(E.near.name)}` : "";
  st.innerHTML = `<div class="eyes-grid">${list.map((p, i) => `<button class="eyes-ph" data-ph="${i}" title="${esc(p.title)}"><img loading="lazy" alt="" src="${esc(p.thumb)}"><span>${p.km < 1 ? "<1" : p.km.toFixed(0)} km</span></button>`).join("")}</div>
    <p class="eyes-cap">Ground truth · ${list.length} geotagged public photo${list.length > 1 ? "s" : ""}${nearCity} · pre-event reference, nearest first · click to enlarge</p>`;
  st.querySelector(".eyes-grid").addEventListener("click", (ev) => { const b = ev.target.closest("[data-ph]"); if (!b) return; const p = list[+b.dataset.ph];
    eyesLb(`<figure class="eyes-lb-photo"><img alt="" src="${esc(p.big)}"><figcaption><b>${esc(p.title)}</b><span>${p.km < 1 ? "<1" : p.km.toFixed(1)} km from the ${esc(E.what || "epicentre")}${p.date ? " · taken " + esc(p.date) : ""} · pre-event reference photo</span><span>© ${esc(p.author)} · ${esc(p.lic)} · <a href="${esc(p.page)}" target="_blank" rel="noopener">Wikimedia Commons ↗</a></span></figcaption></figure>`); });
}
// ---------- v31 public cameras: agency webcams with live images + owner-published webcam pages
let camIdxP = null, ashP = null;
const loadCamIdx = () => camIdxP ||= fetch(DATA + "cams.json" + DV).then((r) => r.json()).catch(() => { camIdxP = null; return { caltrans: [], ndbc: [] }; });
const loadAsh = () => ashP ||= fetch("https://volcview.wr.usgs.gov/ashcam-api/webcamApi/webcams").then((r) => r.json()).then((j) => j.webcams || []).catch(() => { ashP = null; return []; });
const camBust = (u) => u + (u.includes("?") ? "&" : "?") + "t=" + Math.floor(Date.now() / 12e4);
const camKm = (E, lat, lon) => arcDegrees(E.lon, E.lat, lon, lat) * 111.195;
const fmtKm = (km) => km < 1 ? "<1" : km.toFixed(0);
function eyesCams(full) {
  const E = eyes; if (!E) return;
  let cached = eyesCache.get(E.key + ":cam"); if (cached?.osmErr) cached = { ...cached, osm: false, osmErr: false };
  E.camBase ||= cached ? Promise.resolve(cached) : camsBase(E);
  if (full) E.camFull ||= E.camBase.then((r) => r.osm ? r : camsOsm(E, r));
  (full ? E.camFull : E.camBase).then((r) => {
    if (eyes !== E || !r) return;
    if (E.cams?.osm && !r.osm) return;
    E.cams = r; eyesCache.set(E.key + ":cam", r); eyesSync();
    if (E.tab === "cams") eyesCamsRender();
  });
}
async function camsBase(E) {
  const R = E.camKm || 150, live = [], now = Date.now();
  const W = Math.min(R * 3, 900), [idx, ash, links] = await Promise.all([loadCamIdx(), loadAsh(), camsWikidata(E, Math.min(W, 400)).catch(() => [])]);
  for (const [lat, lon, d, slug, name, place] of idx.caltrans) {
    const km = camKm(E, lat, lon); if (km > W) continue;
    const base = `https://cwwp2.dot.ca.gov/data/d${d}/cctv/image/${slug}/`;
    live.push({ src: "Caltrans", kind: "Traffic cam" + (place ? " · " + place : ""), name, km, img: `${base}${slug}.jpg`, frames: [1, 2, 3, 4].map((i) => `${base}previous/${slug}-${i}.jpg`), page: `https://cwwp2.dot.ca.gov/vm/loc/d${d}/${slug}.htm` });
  }
  for (const [lat, lon, id, name] of idx.ndbc) {
    const km = camKm(E, lat, lon); if (km > W) continue;
    live.push({ src: "NOAA NDBC", kind: "Buoy cam · station " + id, name, km, wide: true, latest: true, img: `https://www.ndbc.noaa.gov/buoycam.php?station=${encodeURIComponent(id)}`, page: `https://www.ndbc.noaa.gov/station_page.php?station=${encodeURIComponent(id)}` });
  }
  for (const c of ash) {
    if (c.hasImages !== "Y" || (!c.latitude && !c.longitude) || !c.currentMediumImageUrl) continue;
    const age = now - (c.lastImageTimestamp || 0) * 1e3, km = camKm(E, c.latitude, c.longitude);
    if (age > 30 * DAY_MS || km > W) continue;
    live.push({ src: "USGS AshCam", kind: c.vName ? "Volcano cam · " + c.vName : c.faaInd === "Y" ? "FAA weather cam" : "Volcano observatory cam", name: c.webcamName, km, age, img: c.currentMediumImageUrl, big: c.currentImageUrl, clear: c.clearImageUrl, page: /^https?:/.test(c.externalUrl || "") ? c.externalUrl : null });
  }
  live.sort((a, b) => a.km - b.km);
  const inR = live.filter((c) => c.km <= R), pick = inR.length >= 4 ? inR : live.slice(0, Math.max(inR.length, 6));
  return { live: pick.slice(0, 36), more: Math.max(0, inR.length - 36), wider: pick.length > inR.length, links, osm: false, R };
}
async function camsWikidata(E, R) {
  const q = `SELECT ?item ?itemLabel ?cam ?dist WHERE { SERVICE wikibase:around { ?item wdt:P625 ?c. bd:serviceParam wikibase:center "Point(${E.lon.toFixed(4)} ${E.lat.toFixed(4)})"^^geo:wktLiteral; wikibase:radius "${R.toFixed(0)}"; wikibase:distance ?dist. } ?item wdt:P4238 ?cam. SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } } ORDER BY ?dist LIMIT 30`;
  const j = await fetch("https://query.wikidata.org/sparql?format=json&query=" + encodeURIComponent(q), { signal: E.ctl.signal }).then((r) => r.json());
  return camLinks(j.results.bindings.map((b) => ({ src: "Wikidata", name: b.itemLabel?.value, url: b.cam.value, km: +b.dist.value })));
}
async function camsOsm(E, r) {
  const m = Math.round(Math.min(r.R, 40) * 1e3), at = `(around:${m},${E.lat.toFixed(4)},${E.lon.toFixed(4)})`;
  const q = `[out:json][timeout:15];(nw${at}["contact:webcam"];nw${at}["webcam"~"^http"];);out center tags 40;`;
  try {
    const sig = AbortSignal.any([E.ctl.signal, AbortSignal.timeout(2e4)]);
    const j = await Promise.any(["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"].map((u) =>
      fetch(u + "?data=" + encodeURIComponent(q), { signal: sig }).then((x) => { if (!x.ok) throw new Error("overpass " + x.status); return x.json(); })));
    const hasCt = r.live.some((c) => c.src === "Caltrans");
    const osm = j.elements.map((e) => { const t = e.tags || {}, la = e.lat ?? e.center?.lat, lo = e.lon ?? e.center?.lon;
      return { src: "OpenStreetMap", name: t.name || t["name:en"] || t.description || (t.tourism ? t.tourism.replace(/_/g, " ") + " webcam" : "Webcam"), url: t["contact:webcam"] || t.webcam, km: la == null ? r.R : camKm(E, la, lo) }; })
      .filter((l) => !(hasCt && /cwwp2\.dot\.ca\.gov/.test(l.url)));
    return { ...r, links: camLinks([...r.links, ...osm]), osm: true };
  } catch (err) {
    return E.ctl.signal.aborted ? null : { ...r, osm: true, osmErr: true };
  }
}
function camLinks(list) {
  const seen = new Set();
  return list.filter((l) => { if (!l.url || !/^https?:\/\//i.test(l.url)) return false; const k = l.url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "").toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.km - b.km).slice(0, 30);
}
function eyesCamsRender() {
  const st = $("eyes-stage"), E = eyes; if (!st || !E) return;
  clearTimeout(E.camT);
  const r = E.cams;
  if (!r) { st.innerHTML = `<div class="eyes-swipe loading"><div class="eyes-spin"><i></i><span>Finding public cameras near the ${esc(E.what || "epicentre")}…</span></div></div>`; return; }
  const badge = (c) => c.latest ? "Latest" : c.age > 6 * 36e5 ? "Last image " + ageText(c.age) + " ago" : "● Live";
  st.innerHTML = `<h5 class="cam-h">Live public cameras · ${r.wider && r.live.length ? `${r.live.length} nearest, up to ${fmtKm(r.live.at(-1).km)} km away` : `${r.live.length}${r.more ? ` nearest of ${r.live.length + r.more}` : ""} within ${r.R} km`}<span class="cam-off"></span></h5>
    ${r.live.length ? `<div class="cam-grid">${r.live.map((c, i) => `<button class="cam-card${c.wide ? " wide" : ""}" data-cam="${i}" title="${esc(c.name)}"><span class="cam-img"><img loading="lazy" alt=""${c.src === "Caltrans" ? ` crossorigin="anonymous"` : ""} src="${esc(camBust(c.img))}"><i class="cam-live${c.age > 6 * 36e5 ? " old" : ""}">${badge(c)}</i><i class="cam-km">${fmtKm(c.km)} km</i></span><b>${esc(c.name)}</b><small>${esc(c.src)} · ${esc(c.kind)}</small></button>`).join("")}</div>`
      : `<p class="muted cam-none">No agency live cameras within ${r.R} km. Live feeds cover volcano &amp; FAA networks (USGS AshCam: Alaska, Cascades, Hawaii, N. Pacific), California highways (Caltrans) and NOAA buoys.</p>`}
    <h5 class="cam-h">Webcam pages · ${r.links.length}${r.osm ? r.osmErr ? ` · OpenStreetMap servers busy <button class="cam-retry">Retry</button>` : "" : " · searching OpenStreetMap…"}</h5>
    ${r.links.length ? `<ul class="cam-links">${r.links.map((l) => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.name || "Webcam")} ↗</a><span>${fmtKm(l.km)} km · ${esc(l.src)}</span></li>`).join("")}</ul>` : r.osm ? `<p class="muted">No published webcam pages found nearby.</p>` : ""}
    <p class="eyes-cap">Public agency cameras and owner-published webcam pages only · live images refresh every 2 min while this tab is open · click a camera to enlarge</p>`;
  const dead = (img) => { const card = img.closest(".cam-card"); if (!card || card.classList.contains("dead")) return; card.classList.add("dead");
    const n = st.querySelectorAll(".cam-card.dead").length, o = st.querySelector(".cam-off"); if (o) o.textContent = ` · ${n} offline hidden`; };
  st.querySelectorAll(".cam-card img").forEach((img) => {
    img.addEventListener("error", () => dead(img));
    if (img.crossOrigin) img.addEventListener("load", () => camBlank(img) && dead(img));
  });
  st.querySelector(".cam-retry")?.addEventListener("click", () => { E.camFull = null; E.camBase = Promise.resolve({ ...r, osm: false, osmErr: false }); E.cams = { ...r, osm: false, osmErr: false }; eyesCamsRender(); eyesCams(true); });
  st.querySelector(".cam-grid")?.addEventListener("click", (ev) => { const b = ev.target.closest("[data-cam]"); if (b) eyesCamLb(r.live[+b.dataset.cam]); });
  const tick = () => { if (eyes !== E || E.tab !== "cams" || !$("eyes-stage")) return;
    $("eyes-stage").querySelectorAll(".cam-card:not(.dead)").forEach((b) => { b.querySelector("img").src = camBust(r.live[+b.dataset.cam].img); });
    E.camT = setTimeout(tick, 12e4); };
  E.camT = setTimeout(tick, 12e4);
}
// Caltrans serves a white "Temporarily Unavailable" card (HTTP 200) for offline cameras.
function camBlank(img) {
  try {
    const cv = document.createElement("canvas"); cv.width = 40; cv.height = 24;
    const g = cv.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight * .8, 0, 0, 40, 24);
    const d = g.getImageData(0, 0, 40, 24).data; let w = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) w++;
    return w / 960 > .55;
  } catch { return false; }
}
function eyesCamLb(c) {
  const E = eyes; if (!c || !E) return;
  const shots = [["Now", camBust(c.big || c.img)], ...(c.frames || []).map((u, i) => [`−${(i + 1) * 15}m`, camBust(u)]), ...(c.clear ? [["Clear-day reference", c.clear]] : [])];
  eyesLb(`<figure class="eyes-lb-photo cam-lb${c.wide ? " wide" : ""}"><img alt="" src="${esc(shots[0][1])}">
    ${shots.length > 1 ? `<div class="cam-frames" title="${c.frames ? "Previous Caltrans frames (approximate times)" : "Compare with a clear-weather reference frame"}">${shots.map(([l], i) => `<button data-fr="${i}"${i ? "" : ` class="active"`}>${esc(l)}</button>`).join("")}</div>` : ""}
    <figcaption><b>${esc(c.name)}</b><span>${esc(c.kind)} · ${c.km < 1 ? "<1" : c.km.toFixed(1)} km from the ${esc(E.what || "epicentre")}${c.age ? " · last image " + ageText(c.age) + " ago" : ""}</span><span>${esc(c.src)}${c.page ? ` · <a href="${esc(c.page)}" target="_blank" rel="noopener noreferrer">Source page ↗</a>` : ""}</span></figcaption></figure>`);
  const lb = $("eyes-lb");
  lb.querySelector(".cam-frames")?.addEventListener("click", (ev) => { const b = ev.target.closest("[data-fr]"); if (!b) return;
    lb.querySelector(".cam-lb img").src = shots[+b.dataset.fr][1]; lb.querySelectorAll("[data-fr]").forEach((x) => x.classList.toggle("active", x === b)); });
}
function eyesLb(html) {
  cancelAutoClose();
  let lb = $("eyes-lb");
  if (!lb) { lb = document.createElement("div"); lb.id = "eyes-lb"; lb.className = "eyes-lb"; document.body.appendChild(lb);
    lb.addEventListener("click", (e) => { if (e.target === lb || e.target.closest(".eyes-lb-close")) eyesLbClose(); }); }
  lb.innerHTML = `<button class="eyes-lb-close" aria-label="Close">×</button>${html}`; lb.hidden = false;
}
function eyesLbClose() { const lb = $("eyes-lb"); if (lb) { lb.hidden = true; lb.innerHTML = ""; } }
addEventListener("keydown", (e) => { if (e.key !== "Escape") return; if ($("eyes-lb") && !$("eyes-lb").hidden) eyesLbClose(); else if ($("eyes-pop") && !$("eyes-pop").hidden) eyesClosePop(); else return; e.stopImmediatePropagation(); }, true);

// ---------- exposure lens: USGS ShakeMap + PAGER, with an instant model estimate as fallback ----------
// Rough intensity prediction (Atkinson & Wald 2007, California form) for events without a ShakeMap yet.
function ipe(M, epiKm, depth) {
  const R = Math.sqrt(epiKm * epiKm + depth * depth + 196), l = Math.log10(R);
  return clamp(12.27 + 2.27 * (M - 6) + .1304 * (M - 6) ** 2 - 1.3 * l - .000707 * R + 1.95 * Math.max(0, Math.log10(R / 30)) - .577 * M * l, 1, 10);
}
function radiusFor(M, depth, level) {
  if (ipe(M, 0, depth) < level) return 0;
  let lo = 0, hi = 3000;
  if (ipe(M, hi, depth) >= level) return hi;
  for (let i = 0; i < 36; i++) { const mid = (lo + hi) / 2; ipe(M, mid, depth) >= level ? lo = mid : hi = mid; }
  return lo;
}
const byImpact = (a, b) => Math.round(b.mmi * 2) - Math.round(a.mmi * 2) || b.pop - a.pop;
const chip = (v, est) => `<i class="mmi-chip${v >= 8.5 ? " dark" : ""}${est ? " est" : ""}" style="--mc:${mmiHex(v)}">${ROMAN[clamp(Math.round(v), 1, 10)]}</i>`;
function placesIn(sample, lon, lat, maxKm) {
  const out = [];
  for (const [name, country, pop, , clon, clat] of cities) {
    const km = arcDegrees(lon, lat, clon, clat) * 111.195;
    if (km > maxKm) continue;
    const mmi = sample(clon, clat);
    if (mmi >= 3) out.push({ name, country, pop, lon: clon, lat: clat, mmi, km });
  }
  return out.sort(byImpact).slice(0, 16);
}
function setEstimate(e) {
  const M = e.properties.mag, [lon, lat, depth] = e.geometry.coordinates;
  if (!(M >= 4)) { shake = null; if ($("exposure")) $("exposure").innerHTML = ""; requestFrame(); return; }
  const sample = (lo, la) => ipe(M, arcDegrees(lon, lat, lo, la) * 111.195, depth), contours = [], border = [];
  for (let v = 4; v <= 9; v++) {
    const km = radiusFor(M, depth, v);
    if (km < 3) break;
    contours.push({ v, km, lines: [Array.from({ length: 73 }, (_, i) => destination(lon, lat, i * 5, km))] });
  }
  const outer = clamp(radiusFor(M, depth, 2.5), 40, 1500);
  for (let b = 0; b < 360; b += 10) border.push(destination(lon, lat, b, outer));
  shake = { id: e.id, kind: "est", center: [lon, lat], sample, border, fit: contours.length ? contours[0].lines[0] : border, contours, epiMMI: ipe(M, 0, depth), cities: placesIn(sample, lon, lat, outer) };
  renderExposure(); fitShake(); requestFrame();
}
async function loadExposure(e, det) {
  const pr = det.properties.products || {}, sm = pr.shakemap?.[0], lp = pr.losspager?.[0], key = e.id + ":" + e.properties.updated;
  if (!sm && !lp) { setEstimate(e); return; }
  let data = shakeCache.get(key);
  if (!data) {
    if (!shake) $("exposure").innerHTML = `<p class="muted">Loading ShakeMap &amp; PAGER exposure…</p>`;
    const pick = (prod, ...names) => names.map((n) => prod?.contents?.[n]?.url).find(Boolean);
    const get = async (u) => { if (!u) return null; const r = await fetch(u); if (!r.ok) throw new Error(r.status); return r.json(); };
    const urls = [pick(sm, "download/coverage_mmi_medium_res.covjson", "download/coverage_mmi_low_res.covjson", "download/coverage_mmi_high_res.covjson"),
      pick(sm, "download/cont_mmi.json"), ...["exposures", "cities", "alerts", "comments", "historical_earthquakes"].map((n) => pick(lp, `json/${n}.json`))];
    const res = (await Promise.allSettled(urls.map(get))).map((r) => r.status === "fulfilled" ? r.value : null);
    data = buildUsgsShake(e, sm, ...res);
    shakeCache.set(key, data);
  }
  if (selected?.id !== e.id) return;
  if (!data.sample && !data.expo) { setEstimate(e); return; }
  shake = data; renderExposure(); fitShake(); requestFrame();
}
// after a click, zoom so the shaking footprint fills the view
function fitShake() {
  const pts = shake?.fit || shake?.border;
  if (!shake || pendingFit !== shake.id || !pts?.length) return;
  pendingFit = null;
  const [lon, lat] = shake.center, span = 2 * Math.max(...pts.map(([a, b]) => arcDegrees(lon, lat, a, b)));
  flyTo(lon, lat, clamp(3.15 * .31 * span * rad / .62, ZOOM_MIN, ZOOM_EVENT));
}
function buildUsgsShake(e, sm, cov, cont, expo, cit, alerts, comments, hist) {
  const [lon, lat] = e.geometry.coordinates;
  const data = { id: e.id, kind: "usgs", center: [lon, lat], border: [], contours: [], cities: [], hist: [], expo, alerts, comments, maxmmi: +sm?.properties?.maxmmi || null };
  const ax = cov?.domain?.axes, vals = cov?.ranges?.MMI?.values;
  if (ax?.x && ax?.y && vals?.length === ax.x.num * ax.y.num) {
    const nx = ax.x.num, ny = ax.y.num, x0 = ax.x.start, y0 = ax.y.start, dx = (ax.x.stop - x0) / (nx - 1), dy = (ax.y.stop - y0) / (ny - 1);
    const v = Float32Array.from(vals, (q) => q == null ? NaN : q);
    // CoverageJSON rows run from y.start (south) upward; verified against PAGER city intensities
    data.sample = (lo, la) => {
      let c = (lo - x0) / dx;
      if (c < -1) c = (lo + 360 - x0) / dx; else if (c > nx) c = (lo - 360 - x0) / dx;
      const r = (la - y0) / dy;
      if (!(c >= 0 && r >= 0 && c <= nx - 1 && r <= ny - 1)) return NaN;
      const i = Math.min(nx - 2, c | 0), j = Math.min(ny - 2, r | 0), fx = c - i, fy = r - j, o = j * nx + i;
      edgeF = clamp(Math.min(c, nx - 1 - c, r, ny - 1 - r) / 14, 0, 1) ** 1.5;
      return (v[o] * (1 - fx) + v[o + 1] * fx) * (1 - fy) + (v[o + nx] * (1 - fx) + v[o + nx + 1] * fx) * fy;
    };
    const X1 = x0 + (nx - 1) * dx, Y1 = y0 + (ny - 1) * dy;
    for (let i = 0; i <= 10; i++) { const t = i / 10, xs = x0 + t * (X1 - x0), ys = y0 + t * (Y1 - y0); data.border.push([xs, y0], [xs, Y1], [x0, ys], [X1, ys]); }
  }
  for (const f of cont?.features || []) {
    const g = f.geometry, lines = g?.type === "MultiLineString" ? g.coordinates : g?.type === "LineString" ? [g.coordinates] : [];
    if (lines.length && isFinite(+f.properties?.value)) data.contours.push({ v: +f.properties.value, lines });
  }
  data.contours.sort((a, b) => a.v - b.v);
  if (cit?.all_cities?.length) data.cities = cit.all_cities.filter((c) => c.mmi >= 2).map((c) => ({ name: c.name, lon: +c.lon, lat: +c.lat, pop: +c.pop || 0, mmi: +c.mmi, cap: c.iscap })).sort(byImpact).slice(0, 16);
  else if (data.sample) data.cities = placesIn(data.sample, lon, lat, 1500);
  if (Array.isArray(hist)) data.hist = hist.filter((q) => q && typeof q === "object").map((q) => ({ year: +String(q.Time).slice(0, 4), mag: +q.Magnitude, lon: +q.Lon, lat: +q.Lat, km: +q.Distance, deaths: +q.TotalDeaths || +q.ShakingDeaths || 0, maxmmi: +q.MaxMMI || 0 }))
    .filter((q) => isFinite(q.lon) && isFinite(q.lat) && isFinite(q.mag)).sort((a, b) => a.km - b.km).slice(0, 6);
  return data;
}
function fmtBin(n, econ) {
  n = +n;
  if (econ) return (n >= 1e6 ? n / 1e6 + "T" : n >= 1e3 ? n / 1e3 + "B" : n + "M");
  return n >= 1e6 ? n / 1e6 + "M" : n >= 1e3 ? n / 1e3 + "k" : String(n);
}
function alertCard(a, title, econ) {
  if (!a?.bins?.length) return "";
  const cols = a.bins.map((b, i) => {
    const p = +b.probability || 0, pct = p >= .01 ? Math.round(p * 100) + "%" : p >= .001 ? "<1%" : "—";
    const lo = fmtBin(b.min, econ), hi = fmtBin(b.max, econ);
    const label = econ && +b.min === 0 ? "<" + hi : lo + "+";
    return `<div title="${esc(label)}: ${pct}"><em>${pct}</em><i class="bin ${esc(b.color)}" style="height:${Math.max(2, p * 100).toFixed(1)}%"></i><small>${esc(label)}</small></div>`;
  }).join("");
  return `<div class="alert-card"><div class="ac-head"><span>${title}</span><b class="pager ${esc(a.level)}">${esc(a.level)}</b></div><div class="bins">${cols}</div></div>`;
}
function renderExposure() {
  const el = $("exposure");
  if (!el || !shake || selected?.id !== shake.id) return;
  const s = shake, est = s.kind === "est", h = [];
  h.push(`<div class="exp-head"><h4>Exposure lens</h4><span class="exp-src${est ? " est" : ""}">${est ? "Rough estimate · not USGS" : "USGS ShakeMap · PAGER"}</span></div>`);
  if (est) {
    const inIV = s.cities.filter((c) => c.mmi >= 4).reduce((t, c) => t + c.pop, 0);
    h.push(`<div class="exp-hero"><div><b style="color:${mmiHex(s.epiMMI)}">${ROMAN[clamp(Math.round(s.epiMMI), 1, 10)]}</b><span>Est. peak shaking near epicenter</span></div><div><b>${fmtPop(inIV)}</b><span>Est. people in mapped cities at IV+</span></div></div>`);
    if (s.contours.length) h.push(`<div class="mmi-rows">${s.contours.map((c) => `<div class="mmi-row">${chip(c.v, true)}<span>${esc(MMI[c.v].split(" · ")[1])}</span><b>within ~${c.km < 10 ? "<10" : Math.round(c.km)} km</b></div>`).join("")}</div>`);
    h.push(`<div class="flag prelim"><b>Model estimate, not a measurement</b><span>Generic intensity model (Atkinson &amp; Wald 2007) from magnitude, depth and distance only. Real shaking varies with fault geometry and soil. Replaced automatically when USGS publishes a ShakeMap and PAGER.</span></div>`);
  } else {
    const pe = s.expo?.population_exposure?.aggregated_exposure, ee = s.expo?.economic_exposure?.aggregated_exposure;
    const sum = (arr, from) => (arr || []).slice(from).reduce((t, n) => t + (+n || 0), 0);
    const hero = [];
    if (s.maxmmi) hero.push(`<div><b style="color:${mmiHex(s.maxmmi)}">${ROMAN[clamp(Math.round(s.maxmmi), 1, 10)]}</b><span>Peak shaking (${esc(MMI[clamp(Math.round(s.maxmmi), 1, 10)].split(" · ")[1])})</span></div>`);
    if (pe) hero.push(`<div><b>${fmtPop(sum(pe, 5))}</b><span>People in strong+ shaking (VI+)</span></div><div><b>${fmtPop(sum(pe, 3))}</b><span>People feeling light+ shaking (IV+)</span></div>`);
    if (ee && sum(ee, 3) > 0) hero.push(`<div><b>$${fmtPop(sum(ee, 3))}</b><span>Economic value exposed to IV+</span></div>`);
    if (hero.length) h.push(`<div class="exp-hero">${hero.join("")}</div>`);
    if (pe) {
      const rows = pe.map((n, i) => [i + 1, +n || 0]).filter(([v, n]) => v >= 2 && n > 0).reverse(), top = Math.max(...rows.map((r) => r[1]), 1);
      if (rows.length) h.push(`<h4>Population by shaking intensity</h4><div class="mmi-rows">${rows.map(([v, n]) => `<div class="mmi-row">${chip(v)}<span>${esc(MMI[v].split(" · ")[1])}</span><em><u style="width:${(100 * Math.log10(n + 1) / Math.log10(top + 1)).toFixed(1)}%;--mc:${mmiHex(v)}"></u></em><b>${fmtPop(n)}</b></div>`).join("")}</div>`);
    }
    const cards = alertCard(s.alerts?.fatality, "Estimated fatalities", false) + alertCard(s.alerts?.economic, "Economic losses (USD)", true);
    if (cards) h.push(`<h4>PAGER loss probabilities</h4><div class="alert-cards">${cards}</div>`);
    const c = s.comments || {}, notes = [c.impact1, c.impact2, c.struct_comment, c.secondary_comment].filter((t) => t && String(t).trim());
    if (notes.length) h.push(`<div class="exp-notes">${notes.map((t, i) => `<p${i ? "" : ' class="lead"'}>${esc(t)}</p>`).join("")}</div>`);
  }
  if (s.cities.length) h.push(`<h4>${est ? "Cities likely to feel it" : "Cities by shaking"}</h4><div class="exp-cities">${s.cities.slice(0, 10).map((c) => `<button class="exp-city" data-fly="${c.lon},${c.lat}">${chip(c.mmi, est)}<span>${esc(c.name)}${c.cap ? " ★" : ""}</span><em>${c.pop ? fmtPop(c.pop) : ""}</em></button>`).join("")}</div>`);
  if (!est && s.hist?.length) h.push(`<h4>Past quakes nearby (PAGER)</h4><ul class="exp-hist">${s.hist.map((q) => `<li><button data-fly="${q.lon},${q.lat}"><b>${q.year} · M${q.mag.toFixed(1)}</b><span>${Math.round(q.km)} km away · max ${ROMAN[clamp(Math.round(q.maxmmi), 1, 10)] || "—"}${q.deaths ? ` · <strong>${fmtPop(q.deaths)} deaths</strong>` : ""}</span></button></li>`).join("")}</ul>`
    + (s.comments?.historical_comment ? `<p class="muted">${esc(s.comments.historical_comment)}</p>` : ""));
  el.innerHTML = h.join("");
  el.querySelectorAll("[data-fly]").forEach((b) => b.addEventListener("click", () => { const [lo, la] = b.dataset.fly.split(",").map(Number); flyTo(lo, la, zoom); }));
  lifeFor(selected);
}

// ---------- lifelines: U.S. critical infrastructure inside the shaking (free federal open data, queried on demand) ----------
const LL_ESRI = "https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/", LL_BTS = "https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/";
const LL_MIL = { usa: "Army", usn: "Navy", usaf: "Air Force", usmc: "Marine Corps", ussf: "Space Force", whs: "DoD", dla: "Defense Logistics" };
const fmtMW = (mw) => mw >= 1000 ? (mw / 1000).toFixed(1) + " GW" : Math.round(mw) + " MW";
const llTitle = (s) => String(s || "").toLowerCase().replace(/(^|[\s\-/(&])([a-z])/g, (m, a, b) => a + b.toUpperCase()).trim();
const LL = {
  dams: { name: "High-hazard dams", one: "Dam", color: "#6fc3ff", url: LL_ESRI + "NID_v1/FeatureServer/0",
    where: "HAZARD_POTENTIAL IN ('High','Significant')", fields: "NAME,HAZARD_POTENTIAL,CONDITION_ASSESSMENT,NID_HEIGHT,NID_STORAGE,YEAR_COMPLETED,PRIMARY_DAM_TYPE,RIVER_OR_STREAM",
    order: "NID_STORAGE DESC", max: 1000, reach: 4, cap: 450, rank: 6,
    map: (a) => ({ name: llTitle(a.NAME) || "Unnamed dam", w: +a.NID_STORAGE || 0, hi: a.HAZARD_POTENTIAL === "High", flag: /Poor|Unsatisfactory/.test(a.CONDITION_ASSESSMENT || ""),
      sub: [`${a.HAZARD_POTENTIAL} hazard`, a.NID_HEIGHT ? `${Math.round(a.NID_HEIGHT)} ft` : "", String(a.PRIMARY_DAM_TYPE || "").toLowerCase(), a.YEAR_COMPLETED ? "built " + a.YEAR_COMPLETED : "",
        /Poor|Unsatisfactory|Fair/.test(a.CONDITION_ASSESSMENT || "") ? `${a.CONDITION_ASSESSMENT.toLowerCase()} condition` : "", llTitle(a.RIVER_OR_STREAM)].filter(Boolean).join(" · ") }) },
  hosp: { name: "Hospitals", one: "Hospital", color: "#ff7a7a", url: LL_ESRI + "Structures_Medical_Emergency_Response_v1/FeatureServer/0",
    where: "1=1", fields: "NAME,CITY,STATE", max: 1500, reach: 4, cap: 400, rank: 5,
    map: (a) => ({ name: llTitle(a.NAME), w: 1, sub: [llTitle(a.CITY), a.STATE].filter(Boolean).join(", ") }) },
  power: { name: "Power plants", one: "Power plant", color: "#ffd25a", url: LL_ESRI + "Power_Plants_in_the_US/FeatureServer/0",
    where: "Total_MW >= 5", fields: "Plant_Name,PrimSource,Total_MW,Utility_Na", order: "Total_MW DESC", max: 1500, reach: 4, cap: 450, rank: 4,
    map: (a) => ({ name: a.Plant_Name, w: +a.Total_MW || 0, nuke: /nuclear/i.test(a.PrimSource), sub: [fmtMW(+a.Total_MW || 0), String(a.PrimSource || "").toLowerCase(), a.Utility_Na].filter(Boolean).join(" · ") }) },
  mil: { name: "Military bases", one: "Military base", color: "#c9b2ff", url: LL_BTS + "NTAD_Military_Bases/FeatureServer/0", poly: true,
    where: "1=1", fields: "siteName,featureName,siteReportingComponent", max: 400, reach: 4, cap: 400, rank: 3,
    map: (a) => ({ name: a.featureName || a.siteName, w: 1, sub: [LL_MIL[a.siteReportingComponent] || String(a.siteReportingComponent || "").toUpperCase(), a.siteName !== a.featureName ? a.siteName : ""].filter(Boolean).join(" · ") }) },
  bridges: { name: "Major bridges", one: "Bridge", color: "#e7a86b", url: LL_BTS + "NTAD_National_Bridge_Inventory/FeatureServer/0",
    where: "ADT_029 >= 10000", fields: "FACILITY_CARRIED_007,FEATURES_DESC_006A,ADT_029,YEAR_BUILT_027,BRIDGE_CONDITION", order: "ADT_029 DESC", max: 1500, reach: 5, cap: 250, rank: 2,
    map: (a) => ({ name: `${llTitle(a.FACILITY_CARRIED_007)} over ${llTitle(a.FEATURES_DESC_006A)}`, w: +a.ADT_029 || 0, flag: a.BRIDGE_CONDITION === "P",
      sub: [`${fmtPop(+a.ADT_029 || 0)} vehicles/day`, a.YEAR_BUILT_027 ? "built " + a.YEAR_BUILT_027 : "", { G: "good", F: "fair", P: "poor" }[a.BRIDGE_CONDITION] ? { G: "good", F: "fair", P: "poor" }[a.BRIDGE_CONDITION] + " condition" : ""].filter(Boolean).join(" · ") }) },
  schools: { name: "Schools", one: "School", color: "#9fe0a8", url: "https://services1.arcgis.com/Ua5sjt3LWTPigjyD/arcgis/rest/services/Public_School_Locations_Current/FeatureServer/0",
    where: "1=1", fields: "NAME,CITY,STATE", max: 1500, reach: 5, cap: 200, rank: 1,
    map: (a) => ({ name: llTitle(a.NAME), w: 0, sub: [llTitle(a.CITY), a.STATE].filter(Boolean).join(", ") }) },
};
const LL_SVG = {
  dams: { f: "M1 21 5.5 3h4.5L8 21z", s: "M12 8q2.5-2 5 0t5 0M12 13q2.5-2 5 0t5 0M12 18q2.5-2 5 0t5 0" },
  hosp: { f: "M8.5 2h7v6.5H22v7h-6.5V22h-7v-6.5H2v-7h6.5z" },
  power: { f: "M14 1 3.5 14H11l-1.5 9L20.5 9.5H13z" },
  mil: { f: "m12 1.5 3.1 7 7.4.6-5.6 4.9 1.7 7.4L12 17.5l-6.6 3.9 1.7-7.4-5.6-4.9 7.4-.6z" },
  bridges: { f: "M0 7h24v3H0zM2 10v11h3v-3a7 7 0 0 1 14 0v3h3V10z" },
  schools: { f: "M12 2 0 8.5l12 6.5 9.5-5.2V17h2.5V8.5zM4.5 13v4.5C4.5 19.4 7.9 21 12 21s7.5-1.6 7.5-3.5V13L12 17z" },
};
const llIcon = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${LL_SVG[k].f}" fill="currentColor"/>${LL_SVG[k].s ? `<path d="${LL_SVG[k].s}" fill="none" stroke="currentColor" stroke-width="2"/>` : ""}</svg>`;
const LL_GEOM = {};
const llGeom = (k) => LL_GEOM[k] ||= { f: new Path2D(LL_SVG[k].f), s: LL_SVG[k].s ? new Path2D(LL_SVG[k].s) : null };
// heuristic ShakeCast-style tiers by intensity at the site; not an engineering fragility model
const LL_TIER = [[8, "Inspect now", "#ff4f4f"], [7, "Inspect now", "#ff6a4a"], [6, "High priority", "#ff9d47"], [5, "Check", "#ffd25a"], [4, "Monitor", "#9fd3a9"]];
const llTier = (v) => LL_TIER.find(([m]) => Math.round(v) >= m) || null;
const LL_US = [[24, 50, -125, -66], [50, 72, -180, -129], [50, 56, 170, 180], [18, 23, -161, -154], [17.5, 18.8, -68, -64.5], [13, 21, 144, 146.5]];
const lifeCache = new Map();
let life = null, llSel = null, llFilter = "";
function llInUS(lon, lat, km) {
  const m = km / 111.195, mx = m / Math.max(.25, Math.cos(lat * rad));
  return LL_US.some(([s, n, w, e]) => lat >= s - m && lat <= n + m && lon >= w - mx && lon <= e + mx);
}
async function llQuery(k, c, lon, lat, km) {
  const p = new URLSearchParams({ f: "json", where: c.where, outFields: c.fields, geometry: `${lon.toFixed(4)},${lat.toFixed(4)}`, geometryType: "esriGeometryPoint", inSR: "4326", outSR: "4326",
    distance: String(Math.round(km)), units: "esriSRUnit_Kilometer", spatialRel: "esriSpatialRelIntersects", resultRecordCount: String(c.max), geometryPrecision: "4" });
  if (c.order) p.set("orderByFields", c.order);
  if (c.poly) { p.set("returnCentroid", "true"); p.set("maxAllowableOffset", "0.01"); }
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 30e3);
  try {
    const r = await fetch(`${c.url}/query?${p}`, { signal: ac.signal });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error.message);
    const out = [];
    for (const f of j.features || []) {
      let x = f.centroid?.x ?? f.geometry?.x, y = f.centroid?.y ?? f.geometry?.y;
      const ring = f.geometry?.rings?.[0];
      if (x == null && ring?.length) { x = ring.reduce((t, q) => t + q[0], 0) / ring.length; y = ring.reduce((t, q) => t + q[1], 0) / ring.length; }
      if (isFinite(x) && isFinite(y)) out.push({ k, lon: x, lat: y, ...c.map(f.attributes || {}) });
    }
    return out;
  } finally { clearTimeout(timer); }
}
function lifeFor(e) {
  if (!e) return;
  if (life?.id === e.id) return renderLifelines();
  if (lifeCache.has(e.id)) { life = lifeCache.get(e.id); return renderLifelines(); }
  const M = e.properties.mag || 0, [lon, lat, depth] = e.geometry.coordinates, r4 = radiusFor(M, depth, 4), r5 = radiusFor(M, depth, 5);
  const L = life = { id: e.id, M, lon, lat, depth, cats: {}, us: r4 >= 6 && llInUS(lon, lat, r4), more: false };
  lifeCache.set(e.id, L);
  if (!L.us) return renderLifelines();
  for (const [k, c] of Object.entries(LL)) {
    const km = clamp((c.reach === 5 ? Math.max(r5, r4 * .45) : r4) * 1.2, 12, c.cap);
    L.cats[k] = { state: "loading", items: [], km };
    llQuery(k, c, lon, lat, km)
      .then((items) => { L.cats[k] = { state: "ok", items, km, capped: items.length >= c.max }; })
      .catch((err) => { L.cats[k] = { state: "error", items: [], km }; L.failed = true; console.warn("Lifelines", k, err.message); })
      .finally(() => {
        if (L.failed && Object.values(L.cats).every((s) => s.state !== "loading")) lifeCache.delete(L.id);
        if (life === L) { renderLifelines(); requestFrame(); }
      });
  }
  renderLifelines();
}
function llMMI(a) {
  let v = shake?.id === life.id && shake.sample ? shake.sample(a.lon, a.lat) : NaN;
  if (!(v >= 0)) v = ipe(life.M, arcDegrees(life.lon, life.lat, a.lon, a.lat) * 111.195, life.depth);
  return v;
}
const llSort = (a, b) => Math.round(b.mmi) - Math.round(a.mmi) || LL[b.k].rank - LL[a.k].rank || b.w - a.w || b.mmi - a.mmi;
function renderLifelines() {
  const el = $("lifelines");
  if (!el || !life || selected?.id !== life.id) return;
  if (!life.us) { el.innerHTML = ""; life.vis = []; return; }
  const est = shake?.id !== life.id || shake.kind === "est", cats = Object.entries(LL), all = [];
  for (const [k] of cats) for (const a of life.cats[k]?.items || []) { a.mmi = llMMI(a); if (a.mmi >= 3.5) all.push(a); }
  all.sort(llSort);
  life.vis = all; life.top = all.filter((a) => LL[a.k].rank >= 3).slice(0, 3);
  const pending = cats.filter(([k]) => life.cats[k]?.state === "loading").length;
  const n5 = all.filter((a) => a.mmi >= 4.5).length, n6 = all.filter((a) => a.mmi >= 5.5).length;
  const tiles = cats.map(([k, c]) => {
    const st = life.cats[k] || {}, its = all.filter((a) => a.k === k), v5 = its.filter((a) => a.mmi >= 4.5), top = its.reduce((m, a) => Math.max(m, a.mmi), 0);
    const extra = !v5.length ? (its.length ? `${its.length} in light shaking (IV)` : "none in felt shaking")
      : k === "power" ? fmtMW(v5.reduce((t, a) => t + a.w, 0)) + " capacity" + (v5.some((a) => a.nuke) ? " · ☢ nuclear" : "")
      : k === "bridges" ? fmtPop(v5.reduce((t, a) => t + a.w, 0)) + " vehicles/day"
      : k === "dams" ? `${v5.filter((a) => a.hi).length} rated high hazard`
      : `${its.length} feel IV or more`;
    const busy = st.state === "loading", bad = st.state === "error";
    return `<button class="ll-tile${llFilter === k ? " active" : ""}" data-llf="${k}" style="--lc:${c.color}"${bad ? " disabled" : ""} title="${esc(c.name)} in moderate or stronger shaking (V+)">
      <span class="ll-ico">${llIcon(k)}</span><b>${busy ? "…" : bad ? "—" : v5.length}</b>${top >= 3.5 ? chip(top, est) : "<i></i>"}
      <em>${esc(c.name)}</em><small>${busy ? "querying…" : bad ? "source unavailable" : esc(extra)}</small></button>`;
  }).join("");
  const list = all.filter((a) => (!llFilter || a.k === llFilter) && (llFilter || a.mmi >= 4.5 || n5 === 0)), lim = life.more ? 60 : 12;
  const rows = list.slice(0, lim).map((a) => {
    const t = llTier(a.mmi), c = LL[a.k];
    return `<button class="ll-row${llSel === a ? " sel" : ""}" data-lli="${all.indexOf(a)}" style="--lc:${c.color}">${chip(a.mmi, est)}<span class="ll-ico">${llIcon(a.k)}</span>
      <span><b>${esc(a.name)}</b><small${a.flag ? ' class="warn"' : ""}>${esc(c.one)} · ${esc(a.sub)}</small></span>${t ? `<i class="ll-tier" style="--tc:${t[2]}">${t[1]}</i>` : "<i></i>"}</button>`;
  }).join("");
  const capped = cats.some(([k]) => life.cats[k]?.capped);
  el.innerHTML = `<div class="exp-head"><h4>Lifelines · U.S. infrastructure</h4><span class="exp-src${est ? " est" : ""}">${est ? "Shaking estimated" : "Shaking from ShakeMap"}</span></div>
    <p class="ll-sum">${pending ? `Querying ${pending} federal dataset${pending > 1 ? "s" : ""}… ` : ""}${all.length ? `<b>${n5}</b> mapped lifelines in moderate+ shaking (V+)${n6 ? ` · <b class="hot">${n6}</b> in strong+ (VI+)` : ""}` : pending ? "" : "No mapped lifelines in felt shaking (IV+)."}</p>
    <div class="ll-tiles">${tiles}</div>
    ${rows ? `<h4>${llFilter ? esc(LL[llFilter].name) + " by shaking" : "Inspection priority"}${llFilter ? ` <button class="hz-link" data-llf="">show all</button>` : ""}</h4><div class="ll-list">${rows}</div>` : ""}
    ${list.length > lim ? `<button class="hz-link ll-more" data-llmore>+ ${list.length - lim} more</button>` : ""}
    <p class="muted ll-foot">Tiers are a ShakeCast-style rule of thumb by shaking at each site, not an engineering damage assessment. Sources: EIA-860M power plants, USACE National Inventory of Dams, USGS National Structures, FHWA National Bridge Inventory (≥10k vehicles/day), NCES schools, DoD MIRTA bases${capped ? "; largest sites only where results were capped" : ""}.</p>`;
  el.onclick = (ev) => {
    const f = ev.target.closest("[data-llf]"), r = ev.target.closest("[data-lli]");
    if (ev.target.closest("[data-llmore]")) { life.more = true; renderLifelines(); return; }
    if (f) { llFilter = llFilter === f.dataset.llf ? "" : f.dataset.llf; life.more = false; renderLifelines(); requestFrame(); return; }
    if (r) selectLife(life.vis[+r.dataset.lli]);
  };
}
function selectLife(a) {
  if (!a) return;
  llSel = a; bumpAutoClose(); if (wave) wave.userCam = true;
  flyTo(a.lon, a.lat, Math.min(zoom, .16));
  renderLifelines(); requestFrame();
  $("lifelines")?.querySelector(".ll-row.sel")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}
function drawLifelines() {
  const vis = life?.vis || [];
  for (const a of vis) a._vis = false;
  if (!vis.length || !layers.ll || selected?.id !== life.id) return;
  const ctx = sctx, mag = magnification();
  ctx.lineJoin = "round";
  // vis is priority-sorted: grant badges greedily, skipping any that would overlap one already placed
  const placed = [], budget = mag >= 40 ? 400 : mag >= 14 ? 90 : 45;
  for (const a of vis) {
    a._badge = false;
    if (llFilter && a.k !== llFilter) continue;
    const p = project(a.lon, a.lat);
    if (!p.visible) continue;
    a._vis = true; a._x = p.x; a._y = p.y;
    const big = LL[a.k].rank >= 3;
    const want = llSel === a || (a.mmi >= 6.5 ? mag >= 4 : big ? a.mmi >= 5.5 && mag >= 9 || mag >= 30 : mag >= 40);
    if (!want || (llSel !== a && placed.length >= budget)) continue;
    const r = big ? 8.5 : 6.5;
    if (llSel !== a && placed.some((q) => Math.abs(q[0] - p.x) < q[2] + r + 2 && Math.abs(q[1] - p.y) < q[2] + r + 2)) continue;
    placed.push([p.x, p.y, r]); a._badge = true;
  }
  for (const a of vis) {
    if (!a._vis || a._badge) continue;
    const big = LL[a.k].rank >= 3, p = { x: a._x, y: a._y };
    a._r = big ? 3.2 : 2.3;
    ctx.globalAlpha = a.mmi >= 5 ? 1 : .55;
    ctx.fillStyle = mmiHex(a.mmi); ctx.strokeStyle = "rgba(4,10,18,.9)"; ctx.lineWidth = 1;
    ctx.beginPath(); big ? ctx.rect(p.x - a._r, p.y - a._r, a._r * 2, a._r * 2) : ctx.arc(p.x, p.y, a._r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.globalAlpha = 1;
  for (const a of vis.slice().reverse()) {
    if (!a._badge) continue;
    const big = LL[a.k].rank >= 3, col = mmiHex(a.mmi), p = { x: a._x, y: a._y };
    const r = a._r = big ? 8.5 : 6.5, g = llGeom(a.k);
    ctx.fillStyle = col; ctx.strokeStyle = "rgba(4,10,18,.95)"; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.roundRect(p.x - r, p.y - r, r * 2, r * 2, 3); ctx.fill(); ctx.stroke();
    ctx.save(); ctx.translate(p.x - r * .7, p.y - r * .7); ctx.scale(r * 1.4 / 24, r * 1.4 / 24);
    ctx.fillStyle = ctx.strokeStyle = a.mmi >= 8.5 ? "#fff4d6" : "#0b1320"; ctx.lineWidth = 2.4;
    ctx.fill(g.f); if (g.s) ctx.stroke(g.s);
    ctx.restore();
    if (a.flag) { ctx.fillStyle = "#ff4f4f"; ctx.strokeStyle = "#0b1320"; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(p.x + r, p.y - r, 3, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
  }
  const labels = [...new Set([...(llSel?._vis ? [llSel] : []), ...(mag >= 9 ? (life.top || []).filter((a) => a._vis && (!llFilter || a.k === llFilter)) : [])])];
  ctx.font = "600 10px 'Segoe UI', sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
  const boxes = [];
  for (const a of labels) {
    const t = `${ROMAN[clamp(Math.round(a.mmi), 1, 10)]} · ${a.name.length > 34 ? a.name.slice(0, 33) + "…" : a.name}`, tw = ctx.measureText(t).width + 10, x = a._x + a._r + 5;
    if (boxes.some((b) => x < b[0] + b[2] && x + tw > b[0] && Math.abs(a._y - b[1]) < 17)) continue;
    boxes.push([x, a._y, tw]);
    ctx.fillStyle = "rgba(5,12,20,.9)"; ctx.fillRect(x, a._y - 8, tw, 16);
    ctx.strokeStyle = LL[a.k].color; ctx.lineWidth = 1; ctx.strokeRect(x + .5, a._y - 7.5, tw - 1, 15);
    ctx.fillStyle = "#efe3c3"; ctx.fillText(t, x + 5, a._y + .5);
  }
  if (llSel?._vis) {
    ctx.strokeStyle = "#f0cf83"; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(llSel._x, llSel._y, llSel._r + 6, 0, Math.PI * 2); ctx.stroke();
  }
}
function pickLife(x, y) {
  if (!layers.ll || !life?.vis || selected?.id !== life.id) return null;
  let best = null, bd = Infinity;
  for (const a of life.vis) {
    if (!a._vis) continue;
    const d = Math.hypot(a._x - x, a._y - y);
    if (d <= Math.max(a._r + 3, 6) && d < bd) { bd = d; best = a; }
  }
  return best;
}
function llTip(a) {
  const t = llTier(a.mmi);
  return `<b style="color:${mmiHex(a.mmi)}">${ROMAN[clamp(Math.round(a.mmi), 1, 10)]}</b> ${esc(a.name)}<small>${esc(LL[a.k].one)} · ${esc(a.sub)}${t ? ` · <span style="color:${t[2]}">${t[1]}</span>` : ""}</small>`;
}
function llLegend() {
  $("ll-legend").innerHTML = Object.entries(LL).map(([k, c]) => `<span><span class="ll-ico" style="--lc:${c.color}">${llIcon(k)}</span>${esc(c.name.replace("High-hazard ", "").replace("Major ", ""))}</span>`).join("")
    + `<span class="ll-note">U.S. sites inside a selected quake's shaking, colored by intensity</span>`;
}

// ---------- tsunami: travel times over ETOPO bathymetry, PTWC-style threat guidance, NCEI history, NWS alerts ----------
const TS_W = 720, TS_H = 360, TS_D = .5, TS_CELL = TS_D * 111195, TS_C = "#5fd7ff", NCEI = "https://www.ngdc.noaa.gov/hazel/hazard-service/api/v1/tsunamis/";
const TS_NA = [0, 0, 1, -1, 1, 1, -1, -1, 1, 1, -1, -1, 2, 2, -2, -2], TS_NB = [1, -1, 0, 0, 1, -1, 1, -1, 2, -2, 2, -2, 1, -1, 1, -1];
const TS_LVL_C = ["#7fcf8f", "#f2d45c", "#f19a4a", "#ff6a55", "#ff3d6e"];
const TS_STOPS = [[0, [255, 77, 77]], [1, [255, 150, 70]], [3, [242, 212, 92]], [6, [95, 215, 255]], [12, [92, 140, 255]], [24, [160, 120, 255]]];
const TS_LUT = Array.from({ length: 241 }, (_, i) => {
  const h = i / 10; let k = 1; while (k < TS_STOPS.length - 1 && TS_STOPS[k][0] < h) k++;
  const [h0, c0] = TS_STOPS[k - 1], [h1, c1] = TS_STOPS[k], f = clamp((h - h0) / (h1 - h0), 0, 1);
  return c0.map((v, j) => Math.round(v + (c1[j] - v) * f));
});
const tsHex = (s) => { const c = TS_LUT[clamp(Math.round(s / 360), 0, 240)]; return `rgb(${c[0]},${c[1]},${c[2]})`; };
const fmtHM = (s) => { const m = Math.max(0, Math.round(s / 60)); return m < 60 ? m + " min" : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`; };
const tcase = (s) => String(s || "").toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
const runupHex = (h) => h >= 10 ? "#ff3d9e" : h >= 5 ? "#ff5a55" : h >= 2 ? "#ff9b4a" : h >= .5 ? "#f2d45c" : "#5fd7ff";
let bathy = null, bathyP = null, tsu = null, tsuPlay = null, tsuAlerts = [], tsuCity = null, tsuClockAt = 0;
const tsuCache = new Map(), runupCache = new Map();
const loadBathy = () => bathyP ||= fetch(DATA + "bathy-05.bin" + DV).then((r) => { if (!r.ok) throw new Error("bathymetry HTTP " + r.status); return r.arrayBuffer(); }).then((b) => (bathy = new Int16Array(b)));
const tsRow = (lat) => clamp(Math.floor((lat + 90) / TS_D), 0, TS_H - 1), tsCol = (lon) => ((Math.floor((lon + 180) / TS_D) % TS_W) + TS_W) % TS_W;
// PTWC-style threat bands by magnitude (deeper sources get a small discount); cap = hours of travel shown
function tsuThreat(M, depth) {
  const m = depth > 70 ? M - .3 : M;
  return m >= 8.6 ? { lvl: 4, cap: 24, hrs: 24, name: "Ocean-wide threat", text: "Hazardous waves are possible across the entire ocean basin, for a day or more." }
    : m >= 7.9 ? { lvl: 3, cap: 24, hrs: 3, name: "Regional threat", text: "Hazardous waves are possible on coasts within about 3 hours of travel time; smaller sea-level changes farther away." }
    : m >= 7.6 ? { lvl: 2, cap: 6, km: 1000, name: "Regional threat", text: "Hazardous waves are possible on coasts within about 1,000 km of the epicenter." }
    : m >= 7.1 ? { lvl: 1, cap: 3, km: 300, name: "Local threat", text: "Hazardous waves are possible on coasts within about 300 km of the epicenter." }
    : { lvl: 0, cap: 1.5, km: 100, name: "Minor / local only", text: "A destructive tsunami is unlikely. Small sea-level changes are possible near the epicenter." };
}
const tsuInThreat = (thr, km, t) => thr.lvl >= 4 || (thr.hrs ? t <= thr.hrs * 3600 : km <= thr.km);
function tsuScan(lon, lat, km, fn) {
  const ci = tsRow(lat), cj = Math.floor((lon + 180) / TS_D), di = Math.ceil(km / 55.6) + 1;
  for (let i = Math.max(0, ci - di); i <= Math.min(TS_H - 1, ci + di); i++) {
    const dj = Math.min(TS_W >> 1, Math.ceil(di / Math.max(.05, Math.cos((-89.75 + i * TS_D) * rad))));
    for (let jj = cj - dj; jj <= cj + dj; jj++) {
      const j = ((jj % TS_W) + TS_W) % TS_W, k = i * TS_W + j;
      if (bathy[k] >= -2) continue;
      const d = arcDegrees(lon, lat, -179.75 + j * TS_D, -89.75 + i * TS_D) * 111.195;
      if (d <= km && fn(k, d) === false) return;
    }
  }
}
function tsuNearSea(lon, lat, km) { let hit = false; tsuScan(lon, lat, km, (k) => { if (bathy[k] < -50) { hit = true; return false; } }); return hit; }
// Dijkstra over a 16-neighbour stencil; edge time = distance × mean slowness, slowness = 1/√(g·depth)
function tsuSolve(lon, lat, srcKm) {
  const N = TS_W * TS_H, T = new Float32Array(N).fill(Infinity), slow = new Float32Array(N), done = new Uint8Array(N), cosr = new Float32Array(TS_H);
  for (let k = 0; k < N; k++) slow[k] = bathy[k] < -2 ? 1 / Math.sqrt(9.81 * Math.max(-bathy[k], 25)) : 0;
  for (let i = 0; i < TS_H; i++) cosr[i] = Math.max(.02, Math.cos((-89.75 + i * TS_D) * rad));
  let cap = 1 << 17, hk = new Int32Array(cap), hv = new Float32Array(cap), n = 0;
  const push = (k, v) => {
    if (n === cap) { cap *= 2; const a = new Int32Array(cap); a.set(hk); hk = a; const b = new Float32Array(cap); b.set(hv); hv = b; }
    let i = n++;
    while (i) { const p = (i - 1) >> 1; if (hv[p] <= v) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; }
    hk[i] = k; hv[i] = v;
  };
  const pop = () => {
    const top = hk[0], lk = hk[--n], lv = hv[n]; let i = 0;
    for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && hv[c + 1] < hv[c]) c++; if (hv[c] >= lv) break; hk[i] = hk[c]; hv[i] = hv[c]; i = c; }
    hk[i] = lk; hv[i] = lv; return top;
  };
  // seed the rupture by flooding through sea cells within srcKm from the one nearest the epicentre,
  // so the source never leaks across a landmass into a different sea
  let best = null;
  const near = new Map();
  tsuScan(lon, lat, srcKm + 400, (k, d) => { near.set(k, d); if (!best || d < best[1]) best = [k, d]; });
  if (!best) return null;
  const stack = [best[0]]; T[best[0]] = 0;
  while (stack.length) {
    const k = stack.pop(), i = (k / TS_W) | 0, j = k - i * TS_W; push(k, 0);
    for (let q = 0; q < 8; q++) {
      const i2 = i + TS_NA[q]; if (i2 < 0 || i2 >= TS_H) continue;
      const k2 = i2 * TS_W + (j + TS_NB[q] + TS_W) % TS_W;
      if (T[k2] === 0 || !(near.get(k2) <= srcKm)) continue;
      T[k2] = 0; stack.push(k2);
    }
  }
  while (n) {
    const k = pop(); if (done[k]) continue; done[k] = 1;
    const t = T[k]; if (t > 26 * 3600) break;
    const i = (k / TS_W) | 0, j = k - i * TS_W, sk = slow[k];
    for (let q = 0; q < 16; q++) {
      const a = TS_NA[q], b = TS_NB[q], i2 = i + a; if (i2 < 0 || i2 >= TS_H) continue;
      const k2 = i2 * TS_W + (j + b + TS_W) % TS_W; if (!slow[k2] || done[k2]) continue;
      if (q >= 8 && !slow[(i + (a / 2 | 0)) * TS_W + (j + (b / 2 | 0) + TS_W) % TS_W]) continue; // knight moves can't hop over land
      const nt = t + TS_CELL * Math.hypot(a, b * (cosr[i] + cosr[i2]) * .5) * (sk + slow[k2]) * .5;
      if (nt < T[k2]) { T[k2] = nt; push(k2, nt); }
    }
  }
  return T;
}
// marching squares on the travel-time grid → flat [lon1, lat1, lon2, lat2, …] segments
function tsuContour(T, L) {
  const out = [];
  for (let i = 0; i < TS_H - 1; i++) {
    const r0 = i * TS_W, r1 = r0 + TS_W, y = -89.75 + i * TS_D;
    for (let j = 0; j < TS_W; j++) {
      const j1 = j + 1 === TS_W ? 0 : j + 1, a = T[r0 + j], b = T[r0 + j1], c = T[r1 + j1], d = T[r1 + j];
      if (!(a < 1e9 && b < 1e9 && c < 1e9 && d < 1e9)) continue;
      const A = a > L, B = b > L, C = c > L, D = d > L;
      if (A === B && B === C && C === D) continue;
      const x = -179.75 + j * TS_D, p = [];
      if (A !== B) p.push(x + TS_D * (L - a) / (b - a), y);
      if (B !== C) p.push(x + TS_D, y + TS_D * (L - b) / (c - b));
      if (D !== C) p.push(x + TS_D * (L - d) / (c - d), y + TS_D);
      if (A !== D) p.push(x, y + TS_D * (L - a) / (d - a));
      for (let q = 0; q + 3 < p.length; q += 4) out.push(p[q], p[q + 1], p[q + 2], p[q + 3]);
    }
  }
  return Float32Array.from(out);
}
function tsuCoast(d) {
  const out = [], cap = d.thr.cap * 3600;
  for (const [name, country, pop, , clon, clat] of cities) {
    const i0 = tsRow(clat), j0 = Math.floor((clon + 180) / TS_D);
    let t = Infinity;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const i = i0 + a; if (i < 0 || i >= TS_H) continue;
      const j = ((j0 + b) % TS_W + TS_W) % TS_W, v = d.T[i * TS_W + j];
      if (v < t && arcDegrees(clon, clat, -179.75 + j * TS_D, -89.75 + i * TS_D) * 111.195 <= 45) t = v;
    }
    if (!(t <= cap)) continue;
    const km = arcDegrees(d.lon, d.lat, clon, clat) * 111.195;
    out.push({ name, country, pop, lon: clon, lat: clat, t, km, threat: tsuInThreat(d.thr, km, t) });
  }
  return out.sort((a, b) => a.t - b.t);
}
async function tsunamiFor(e) {
  const box = () => $("tsunami"), [lon, lat, depth] = e.geometry.coordinates, M = e.properties.mag || 0;
  if (tsu?.id === e.id) { renderTsunami(); return; }
  tsu = null; tsuPlay = null; tsuCity = null;
  if (M < 6.5 || depth > 100) { if (box()) box().innerHTML = ""; return; }
  const key = e.id + ":" + M.toFixed(1);
  let data = tsuCache.get(key);
  if (!data) {
    if (box()) box().innerHTML = `<div class="exp-head"><h4>Tsunami</h4><span class="exp-src est">Travel-time model</span></div><p class="muted">Solving wave travel times across the ocean floor…</p>`;
    try { await loadBathy(); } catch (err) { console.error(err); if (box()) box().innerHTML = ""; return; }
    if (selected?.id !== e.id) return;
    const srcKm = clamp(10 ** (-2.44 + .59 * M) / 3.2, 15, 300); // equal-area radius of a Wells & Coppersmith rupture (width ≈ length / 2.5)
    if (!e.properties.tsunami && !tsuNearSea(lon, lat, srcKm + 120)) { if (box()) box().innerHTML = ""; return; }
    await new Promise((r) => setTimeout(r, 20));
    const t0 = performance.now(), T = tsuSolve(lon, lat, srcKm);
    if (!T) { if (box()) box().innerHTML = ""; return; }
    data = { id: e.id, lon, lat, depth, M, t0: e.properties.time, srcKm, T, thr: tsuThreat(M, depth), ms: performance.now() - t0, iso: null, fronts: new Map(), hist: null, histSel: null, sim: !!e._sim, sent: null };
    data.coast = tsuCoast(data);
    tsuCache.set(key, data);
  }
  if (selected?.id !== e.id) return;
  tsu = data; renderTsunami(); requestFrame(); loadTsuHistory(data); tsuSentinels(data);
}
function lonBoxes(a, b) { return a < -180 ? [[a + 360, 180], [-180, b]] : b > 180 ? [[a, 180], [-180, b - 360]] : [[a, b]]; }
async function loadTsuHistory(d) {
  if (d.hist) return;
  d.hist = "loading";
  const dLon = Math.min(25, 4.5 / Math.max(.18, Math.cos(d.lat * rad)));
  try {
    const res = await Promise.all(lonBoxes(d.lon - dLon, d.lon + dLon).map(([a, b]) =>
      fetch(`${NCEI}events?minLatitude=${(d.lat - 4.5).toFixed(2)}&maxLatitude=${(d.lat + 4.5).toFixed(2)}&minLongitude=${a.toFixed(2)}&maxLongitude=${b.toFixed(2)}&minYear=1700&itemsPerPage=200`)
        .then((r) => { if (!r.ok) throw new Error("NCEI HTTP " + r.status); return r.json(); })));
    const items = res.flatMap((j) => j.items || []).filter((x) => x.eventValidity >= 3 && (x.maxWaterHeight > 0 || x.deathsTotal > 0 || x.deaths > 0));
    d.hist = items.map((x) => ({ id: x.id, year: x.year, M: x.eqMagnitude, h: x.maxWaterHeight || 0, deaths: x.deathsTotal ?? x.deaths ?? 0, n: x.numRunups || 0,
      place: [tcase(x.locationName), tcase(x.country)].filter(Boolean).join(", "), lon: x.longitude, lat: x.latitude, volc: x.causeCode === 6 || x.causeCode === 7, slide: x.causeCode === 8 || x.causeCode === 3 }))
      .sort((a, b) => (b.h + Math.log10(1 + b.deaths) * 4) - (a.h + Math.log10(1 + a.deaths) * 4));
  } catch (err) { console.error("NCEI tsunami history:", err); d.hist = []; d.histErr = true; }
  if (tsu === d) renderTsunami();
}
async function toggleRunups(d, ev) {
  if (d.histSel === ev) { d.histSel = null; renderTsunami(); requestFrame(); return; }
  d.histSel = ev; cancelAutoClose();
  if (!runupCache.has(ev.id)) {
    renderTsunami();
    const pages = clamp(Math.ceil((ev.n || 1) / 200), 1, 5);
    const res = await Promise.all(Array.from({ length: pages }, (_, i) => fetch(`${NCEI}runups?tsunamiEventId=${ev.id}&itemsPerPage=200&page=${i + 1}`).then((r) => r.ok ? r.json() : { items: [] }).catch(() => ({ items: [] }))));
    runupCache.set(ev.id, res.flatMap((j) => j.items || []).filter((x) => Number.isFinite(x.latitude) && Number.isFinite(x.longitude))
      .map((x) => ({ lon: x.longitude, lat: x.latitude, h: x.runupHt ?? 0, name: tcase(x.locationName), country: tcase(x.country), km: x.distFromSource || 0, deaths: x.deaths || 0, tt: x.travHours != null ? x.travHours * 60 + (x.travMins || 0) : null }))
      .sort((a, b) => a.h - b.h));
  }
  if (d.histSel !== ev || tsu !== d) return;
  const pts = runupCache.get(ev.id), far = pts.reduce((m, p) => Math.max(m, arcDegrees(ev.lon, ev.lat, p.lon, p.lat)), 0);
  flyTo(ev.lon, ev.lat, spanZoom(clamp(far * 1.6, 6, 110)));
  renderTsunami(); requestFrame();
}
function tsuNow(d) {
  const cap = d.thr.cap * 3600;
  if (tsuPlay?.id === d.id) return Math.min(cap, tsuPlay.from + (performance.now() - tsuPlay.perf) / 1000 * tsuPlay.speed);
  const age = (Date.now() - d.t0) / 1000;
  return age >= 0 && age < cap ? age : null;
}
function playTsunami() {
  const d = tsu; if (!d) return;
  const cap = d.thr.cap * 3600;
  tsuPlay = { id: d.id, perf: performance.now(), from: 0, speed: cap / clamp(d.thr.cap * 1.1, 10, 24) };
  cancelAutoClose();
  flyTo(d.lon, d.lat, d.thr.lvl >= 3 ? ZOOM_HOME * .8 : spanZoom(d.thr.lvl === 2 ? 32 : d.thr.lvl === 1 ? 16 : 9));
  renderTsunami();
}
function renderTsunami() {
  const el = $("tsunami");
  if (!el || !tsu || selected?.id !== tsu.id) return;
  const d = tsu, thr = d.thr, cap = thr.cap * 3600, age = (Date.now() - d.t0) / 1000, live = age >= 0 && age < cap;
  const hot = d.coast.filter((c) => c.threat), first = d.coast[0], playing = tsuPlay?.id === d.id;
  const h = [`<div class="exp-head"><h4>Tsunami</h4><span class="exp-src est">Travel-time model · not a warning</span></div>`];
  if (tsuAlerts.length) h.push(`<a class="ts-alert" href="https://www.tsunami.gov/" target="_blank" rel="noopener"><b>⚠ ${tsuAlerts.length} active NWS tsunami ${tsuAlerts.length > 1 ? "alerts" : "alert"}</b><span>${esc(tsuAlerts.slice(0, 2).map((a) => `${a.ev}: ${a.area}`).join(" · "))}</span></a>`);
  h.push(`<div class="ts-threat" style="--tc:${TS_LVL_C[thr.lvl]}"><i>${"▮".repeat(thr.lvl + 1)}<u>${"▮".repeat(4 - thr.lvl)}</u></i><div><b>${esc(thr.name)}</b><span>${esc(thr.text)}</span></div></div>`);
  h.push(`<div class="exp-hero ts-hero">
    <div><b style="color:${first ? tsHex(first.t) : "inherit"}">${first ? fmtHM(first.t) : "—"}</b><span>${first ? `First city reached: ${esc(first.name)}` : `No large coastal city within ${thr.cap} h`}</span></div>
    <div><b>${hot.length}</b><span>Coastal cities in the threat zone</span></div>
    <div><b>${hot.length ? fmtPop(hot.reduce((s, c) => s + c.pop, 0)) : "—"}</b><span>People living in them</span></div></div>`);
  h.push(`<div class="wv-cta ts-cta"><button class="wv-go ts-go${playing ? " stop" : ""}" data-ts="${playing ? "stop" : "play"}">${playing ? "■ Stop" : `▶ Play the tsunami (${thr.cap} h)`}</button>
    ${live && !playing ? `<span class="wv-live ts-live">● Leading wave is ~${fmtHM(age)} out right now</span>` : `<span class="ts-clock" id="ts-clock">${playing ? "T+0" : ""}</span>`}</div>`);
  if (d.coast.length) h.push(`<div class="ts-table"><div class="ts-row head"><span>Coastal city</span><span>Distance</span><span>ETA</span><span>${live ? "Status" : "Your time"}</span></div>${d.coast.slice(0, 12).map((c, i) =>
    `<button class="ts-row${c.threat ? " hot" : ""}${tsuCity === c ? " sel" : ""}" data-tc="${i}"><span>${esc(c.name)}<small>${esc(c.country)}${c.threat ? " · threat zone" : ""}</small></span><span>${Math.round(c.km).toLocaleString()} km</span><b style="color:${tsHex(c.t)}">${fmtHM(c.t)}</b><em>${live ? (age < c.t ? "in " + fmtHM(c.t - age) : "passed") : esc(fmtShort(d.t0 + c.t * 1000))}</em></button>`).join("")}</div>`);
  h.push(slSection(d));
  h.push(`<h4>Tsunami history nearby</h4>`);
  if (d.hist === "loading" || !d.hist) h.push(`<p class="muted">Searching the NOAA global tsunami database…</p>`);
  else if (!d.hist.length) h.push(`<p class="muted">${d.histErr ? "NOAA NCEI database unavailable right now." : "No recorded tsunamis within ~500 km since 1700."}</p>`);
  else {
    const big = d.hist.reduce((m, x) => x.h > m.h ? x : m, d.hist[0]), dead = d.hist.reduce((s, x) => s + (x.deaths || 0), 0);
    h.push(`<p class="ts-hsum"><b>${d.hist.length}</b> tsunamis recorded within ~500 km since 1700${dead ? ` · <b>${fmtPop(dead)}</b> deaths` : ""} · highest wave <b>${big.h.toFixed(1)} m</b> (${big.year})</p>`);
    h.push(`<ul class="ts-hist">${d.hist.slice(0, 5).map((x, i) => {
      const sel = d.histSel === x, pts = sel ? runupCache.get(x.id) : null, top = pts ? pts.slice(-3).reverse() : [];
      return `<li><button data-th="${i}" class="${sel ? "active" : ""}"><b>${x.year} · ${x.M ? "M" + x.M.toFixed(1) : x.volc ? "volcanic" : x.slide ? "landslide" : "—"} · ${x.h ? x.h.toFixed(1) + " m" : "height n/a"}${x.deaths ? ` · ${fmtPop(x.deaths)} deaths` : ""}</b><span>${esc(x.place)}${x.n ? ` · ${x.n.toLocaleString()} runup${x.n > 1 ? "s" : ""} ${sel ? "on map" : "· tap to map"}` : ""}</span></button>
        ${sel ? (pts ? `<div class="ts-runs">${top.map((p) => `<span><i style="background:${runupHex(p.h)}"></i><b>${p.h.toFixed(1)} m</b> ${esc(p.name)}, ${esc(p.country)}${p.tt != null && p.km > 300 ? ` · ${fmtHM(p.tt * 60)} after` : ""}</span>`).join("")}${pts.length < x.n ? `<small>Showing ${pts.length.toLocaleString()} of ${x.n.toLocaleString()} observations</small>` : ""}</div>` : `<div class="ts-runs"><small>Loading runup observations…</small></div>`) : ""}</li>`;
    }).join("")}</ul>`);
  }
  h.push(`<p class="muted">Arrival times solve the shallow-water wave speed √(g·depth) across ETOPO1 bathymetry on a 0.5° grid, from a ~${Math.round(d.srcKm * 2)} km rupture (solved in ${Math.round(d.ms)} ms). Expect ±10–20%; the first wave is often not the largest. Threat bands follow PTWC message criteria by magnitude. Only official centers issue warnings: <a href="https://www.tsunami.gov/" target="_blank" rel="noopener">tsunami.gov</a>. History and runups: NOAA NCEI Global Historical Tsunami Database.</p>`);
  el.innerHTML = h.join("");
  el.querySelector("[data-ts]")?.addEventListener("click", (ev) => { if (ev.currentTarget.dataset.ts === "stop") { tsuPlay = null; renderTsunami(); } else playTsunami(); });
  el.querySelectorAll("[data-tc]").forEach((b) => b.addEventListener("click", () => { const c = d.coast[+b.dataset.tc]; tsuCity = tsuCity === c ? null : c; cancelAutoClose(); flyTo(c.lon, c.lat, Math.min(zoom, spanZoom(14))); renderTsunami(); requestFrame(); }));
  el.querySelectorAll("[data-th]").forEach((b) => b.addEventListener("click", () => toggleRunups(d, d.hist[+b.dataset.th])));
  el.querySelectorAll("[data-sl]").forEach((b) => b.addEventListener("click", () => { const s = d.sent[+b.dataset.sl]; slSel = slSel === s ? null : s; cancelAutoClose(); if (slSel) flyTo(s.lon, s.lat, Math.min(zoom, spanZoom(24))); requestFrame(); }));
}
// ---------- sea-level sentinels: real tide gauges + DART buoys from IOC, checked against the travel-time model ----------
const SL_OK = new Set(["rad", "ra2", "ra3", "prs", "prt", "prte", "pwl", "bub", "flt", "pr1", "pr2", "wls", "enc", "aqu", "ecs", "stp"]);
const IOC = "https://www.ioc-sealevelmonitoring.org/";
let slRows = null, slP = null;
function loadSL() { return slP ||= fetch(DATA + "sealevel.json" + DV).then((r) => r.json()).then((j) => slRows = j.rows); }
const iocTime = (ms) => new Date(ms).toISOString().slice(0, 16);
function slPick(d) {
  const cap = d.thr.cap * 3600, yr = new Date(d.t0).getUTCFullYear(), out = [];
  for (const [code, name, cc, lon, lat, dart, last] of slRows) {
    if (last < yr) continue;
    const i0 = tsRow(lat), j0 = tsCol(lon);
    let t = Infinity;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const i = i0 + a; if (i < 0 || i >= TS_H) continue;
      const j = ((j0 + b) % TS_W + TS_W) % TS_W, v = d.T[i * TS_W + j];
      if (v < t && arcDegrees(lon, lat, -179.75 + j * TS_D, -89.75 + i * TS_D) * 111.195 <= 45) t = v;
    }
    if (t <= cap) out.push({ code, name: name.replace(/^DART\s+/i, ""), cc, lon, lat, dart: !!dart, eta: t, km: arcDegrees(d.lon, d.lat, lon, lat) * 111.195, state: "loading" });
  }
  out.sort((a, b) => a.eta - b.eta);
  const darts = out.filter((s) => s.dart).slice(0, 4), gauges = out.filter((s) => !s.dart).slice(0, 7);
  return darts.concat(gauges).sort((a, b) => a.eta - b.eta);
}
function slProcess(rows, s, d, from, to) {
  const by = {};
  for (const r of rows) if (r.slevel != null && SL_OK.has(r.sensor)) (by[r.sensor] ||= []).push([Date.parse(r.stime.replace(" ", "T") + "Z"), +r.slevel]);
  let pts = s.dart ? [...(by.prt || []), ...(by.prte || [])] : Object.values(by).sort((a, b) => b.length - a.length)[0] || [];
  pts.sort((a, b) => a[0] - b[0]);
  pts = pts.filter((p, i) => !i || p[0] !== pts[i - 1][0]);
  if (pts.length < 8) return null;
  // high-pass: subtract a centred 2-hour running mean, which removes the tide but keeps 5-60 min tsunami periods
  const W = 3600e3, res = new Float32Array(pts.length);
  let lo = 0, hi = 0, sum = 0;
  for (let i = 0; i < pts.length; i++) {
    while (hi < pts.length && pts[hi][0] <= pts[i][0] + W) sum += pts[hi++][1];
    while (pts[lo][0] < pts[i][0] - W) sum -= pts[lo++][1];
    res[i] = pts[i][1] - sum / (hi - lo);
  }
  // seismic waves shake gauges and DART pressure sensors for the first ~10 min; never call that the tsunami
  const eta = d.t0 + s.eta * 1000, pre = [], t = pts.map((p) => p[0]), guard = d.t0 + 10 * 60e3;
  const start = Math.max(guard, eta - Math.max(10 * 60e3, s.eta * 350));
  for (let i = 0; i < t.length; i++) if (t[i] < d.t0 || (t[i] > guard && t[i] < start - 5 * 60e3)) pre.push(res[i]);
  const noise = pre.length >= 10 ? Math.sqrt(pre.reduce((q, v) => q + v * v, 0) / pre.length) : null;
  const thresh = Math.max(s.dart ? .012 : .05, (noise || 0) * 4);
  let peak = 0, arrival = null;
  for (let i = 0; i < t.length; i++) {
    if (t[i] < start) continue;
    const a = Math.abs(res[i]);
    if (a > peak) peak = a;
    if (arrival == null && a > thresh && (i + 1 < t.length && Math.abs(res[i + 1]) > thresh * .6)) arrival = t[i];
  }
  return { t, res, noise, thresh, peak, arrival, from, to };
}
async function slFetch(s, d) {
  const eta = d.t0 + s.eta * 1000, now = Date.now(), from = Math.max(eta - 2 * 3600e3, d.t0 - 3600e3), to = Math.min(now, eta + 4 * 3600e3);
  if (to - from < 20 * 60e3) { s.state = "awaiting"; return; }
  try {
    const r = await fetch(`${IOC}service.php?query=data&code=${encodeURIComponent(s.code)}&timestart=${iocTime(from)}&timestop=${iocTime(to + 60e3)}&format=json`);
    if (!r.ok) throw new Error(r.status);
    const rows = await r.json();
    s.data = Array.isArray(rows) ? slProcess(rows, s, d, from, to) : null;
    s.state = !s.data ? "nodata" : s.data.arrival ? "detected" : now < eta + 15 * 60e3 ? "awaiting" : "quiet";
  } catch { s.state = "error"; }
}
async function tsuSentinels(d) {
  if (d.sent) return;
  try { await loadSL(); } catch { return; }
  d.sent = slPick(d);
  if (d.sim) { for (const s of d.sent) s.state = "sim"; renderTsunami(); requestFrame(); return; }
  const run = async () => {
    await Promise.all(d.sent.map((s) => slFetch(s, d).then(() => { if (tsu === d) { renderTsunami(); requestFrame(); } })));
  };
  renderTsunami(); await run();
  if (Date.now() - d.t0 < (d.thr.cap + 4) * 3600e3) {
    const timer = setInterval(() => { if (tsu !== d) return clearInterval(timer); if (!document.hidden) run(); }, 120e3);
  }
}
function slSpark(s, d) {
  const x = s.data, W = 236, H = 38;
  if (!x) return "";
  const span = x.to - x.from || 1, amp = Math.max(x.peak, x.thresh * 1.4) * 1.08, X = (t) => ((t - x.from) / span * W).toFixed(1), Y = (v) => (H / 2 - v / amp * H / 2).toFixed(1);
  let p = "";
  for (let i = 0; i < x.t.length; i++) p += (i && x.t[i] - x.t[i - 1] < 20 * 60e3 ? "L" : "M") + X(x.t[i]) + "," + Y(x.res[i]);
  const eta = d.t0 + s.eta * 1000;
  return `<svg class="sl-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <rect x="0" y="${Y(x.thresh)}" width="${W}" height="${(x.thresh / amp * H).toFixed(1)}" class="sl-band"/>
    <line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" class="sl-zero"/>
    ${eta >= x.from && eta <= x.to ? `<line x1="${X(eta)}" x2="${X(eta)}" y1="0" y2="${H}" class="sl-eta"/>` : ""}
    ${x.arrival ? `<line x1="${X(x.arrival)}" x2="${X(x.arrival)}" y1="0" y2="${H}" class="sl-arr"/>` : ""}
    <path d="${p}" class="sl-line${s.state === "detected" ? " hot" : ""}"/></svg>`;
}
const fmtAmp = (m) => m >= 1 ? m.toFixed(2) + " m" : Math.round(m * 100) + " cm";
function slStatus(s, d) {
  const eta = d.t0 + s.eta * 1000, now = Date.now();
  switch (s.state) {
    case "sim": return `<em>Would detect at T+${fmtHM(s.eta)}</em>`;
    case "loading": return `<em>Fetching readings…</em>`;
    case "error": return `<em>Station feed unavailable</em>`;
    case "nodata": return `<em>No readings for this window</em>`;
    case "awaiting": return `<em class="wait">${now < eta ? `Wave due in ${fmtHM((eta - now) / 1000)}` : "Due now · watching"}</em>`;
    case "quiet": return `<em>No clear signal · noise ±${fmtAmp(s.data.noise || s.data.thresh / 4)}</em>`;
    case "detected": {
      const err = Math.round((s.data.arrival - eta) / 60e3);
      return `<em class="hit">Arrived T+${fmtHM((s.data.arrival - d.t0) / 1000)} · <b>±${fmtAmp(s.data.peak)}</b> · model ${err === 0 ? "exact" : (err > 0 ? "+" : "−") + Math.abs(err) + " min"}</em>`;
    }
  }
  return "";
}
function slSection(d) {
  if (!d.sent) return `<h4>Sea-level sentinels</h4><p class="muted">Finding tide gauges and DART buoys in the wave's path…</p>`;
  if (!d.sent.length) return "";
  const hits = d.sent.filter((s) => s.state === "detected"), big = hits.reduce((m, s) => !m || s.data.peak > m.data.peak ? s : m, null);
  const sum = d.sim ? `Scenario: the ${d.sent.length} nearest IOC stations in the wave's path, in the order they would see it.`
    : hits.length ? `<b>${hits.length}</b> of ${d.sent.length} stations recorded the wave · largest <b>±${fmtAmp(big.data.peak)}</b> at ${esc(big.name)}`
    : d.sent.some((s) => s.state === "loading") ? `Pulling live readings from ${d.sent.length} stations…` : `No station has registered a clear tsunami signal yet.`;
  return `<h4>Sea-level sentinels</h4><p class="ts-hsum">${sum}</p><div class="sl-list">${d.sent.map((s, i) =>
    `<button class="sl-row ${s.state}" data-sl="${i}"><span class="sl-name"><i class="${s.dart ? "dart" : "gauge"}"></i><b>${esc(s.name)}</b><small>${s.dart ? "DART buoy" : "Tide gauge"} · ${esc(s.cc)} · ETA ${fmtHM(s.eta)}</small></span>${slStatus(s, d)}${slSpark(s, d)}</button>`).join("")}</div>
    ${d.sim ? "" : `<p class="muted sl-key"><i class="k-eta"></i>predicted arrival <i class="k-arr"></i>detected <i class="k-band"></i>noise band · 2 h running mean removed (detided) · data: <a href="${IOC}" target="_blank" rel="noopener">IOC Sea Level Monitoring</a></p>`}`;
}
function drawSentinels() {
  if (!tsu?.sent?.length || !layers.ts || selected?.id !== tsu.id) return;
  const ctx = sctx;
  ctx.font = "600 10px Segoe UI, sans-serif"; ctx.textBaseline = "middle";
  for (const s of tsu.sent) {
    const p = project(s.lon, s.lat); s._x = p.x; s._y = p.y; s._v = p.visible;
    if (!p.visible) continue;
    const c = s.state === "detected" ? "#ff5a4e" : s.state === "awaiting" || s.state === "sim" ? "#7fe3ff" : "#8b94a3", r = 6;
    ctx.fillStyle = c; ctx.strokeStyle = "#04101c"; ctx.lineWidth = 1.6; ctx.beginPath();
    if (s.dart) { ctx.moveTo(p.x, p.y - r); ctx.lineTo(p.x + r, p.y); ctx.lineTo(p.x, p.y + r); ctx.lineTo(p.x - r, p.y); }
    else { ctx.moveTo(p.x, p.y - r); ctx.lineTo(p.x + r * .9, p.y + r * .7); ctx.lineTo(p.x - r * .9, p.y + r * .7); }
    ctx.closePath(); ctx.fill(); ctx.stroke();
    if (s === slSel) { ctx.strokeStyle = "#f0cf83"; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p.x, p.y, r + 5, 0, Math.PI * 2); ctx.stroke(); }
    if (s.state === "detected") {
      const t = fmtAmp(s.data.peak), w = ctx.measureText(t).width + 8;
      ctx.fillStyle = "rgba(40,6,6,.85)"; ctx.fillRect(p.x + 8, p.y - 7, w, 14);
      ctx.fillStyle = "#ffb3a8"; ctx.fillText(t, p.x + 12, p.y);
    }
  }
}
let slSel = null;

function tsuSegs(ctx, s) {
  ctx.beginPath();
  for (let q = 0; q < s.length; q += 4) {
    const p = project(s[q], s[q + 1]); if (!p.visible) continue;
    const r = project(s[q + 2], s[q + 3]); if (!r.visible) continue;
    ctx.moveTo(p.x, p.y); ctx.lineTo(r.x, r.y);
  }
}
function drawTsunami(w, h) {
  if (!tsu || !layers.ts || selected?.id !== tsu.id) return;
  const d = tsu, cap = d.thr.cap * 3600, ctx = sctx, R = radiusPx(), cx = w * .5, cy = h * .48;
  const band = d.thr.cap <= 1.5 ? 900 : d.thr.cap <= 3 ? 1800 : 3600;
  // arrival-time field, with a bright crest just behind each band line so it reads as wave trains
  const x0 = Math.max(0, Math.floor(cx - R)), y0 = Math.max(0, Math.floor(cy - R)), x1 = Math.min(w, Math.ceil(cx + R)), y1 = Math.min(h, Math.ceil(cy + R)), bw = x1 - x0, bh = y1 - y0;
  if (bw > 2 && bh > 2) {
    const step = Math.max(1, Math.sqrt(bw * bh / 150000)), iw = Math.ceil(bw / step), ih = Math.ceil(bh / step);
    if (fieldCanvas.width !== iw || fieldCanvas.height !== ih) { fieldCanvas.width = iw; fieldCanvas.height = ih; }
    fctx ||= fieldCanvas.getContext("2d");
    const img = fctx.createImageData(iw, ih), px = img.data, T = d.T;
    const sLo = Math.sin(centerLon * rad), cLo = Math.cos(centerLon * rad), sLa = Math.sin(centerLat * rad), cLa = Math.cos(centerLat * rad);
    for (let j = 0; j < ih; j++) {
      const Y = (cy - (y0 + (j + .5) * step)) / R;
      for (let i = 0; i < iw; i++) {
        const X = (x0 + (i + .5) * step - cx) / R, d2 = 1 - X * X - Y * Y;
        if (d2 <= 0) continue;
        const D = Math.sqrt(d2), p1 = Y * cLa + D * sLa, z = -Y * sLa + D * cLa;
        const lon = Math.atan2(X * cLo + z * sLo, -X * sLo + z * cLo) / rad, lat = Math.asin(clamp(p1, -1, 1)) / rad;
        const t = T[tsRow(lat) * TS_W + tsCol(lon)];
        if (!(t <= cap)) continue;
        const c = TS_LUT[Math.min(240, Math.round(t / 360))], o = (j * iw + i) * 4, f = (t / band) % 1;
        px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2];
        px[o + 3] = 255 * (.13 + .24 * (1 - f) ** 3) * (1 - .45 * (t / cap) ** 2);
      }
    }
    fctx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(fieldCanvas, 0, 0, iw, ih, x0, y0, iw * step, ih * step);
  }
  d.iso ||= Array.from({ length: Math.floor(cap / band) }, (_, i) => ({ L: (i + 1) * band, s: tsuContour(d.T, (i + 1) * band) }));
  ctx.lineJoin = ctx.lineCap = "round";
  const placed = [];
  for (const { L, s } of d.iso) {
    tsuSegs(ctx, s);
    ctx.strokeStyle = "rgba(4,10,18,.55)"; ctx.lineWidth = 2.6; ctx.stroke();
    ctx.strokeStyle = tsHex(L); ctx.lineWidth = 1.1; ctx.stroke();
    let best = null, bd = Infinity;
    for (let q = 0; q < s.length; q += 24) {
      const p = project(s[q], s[q + 1]); if (!p.visible || p.x < 30 || p.y < 30 || p.x > w - 30 || p.y > h - 30) continue;
      const dd = Math.hypot(p.x - cx, p.y - cy); if (dd < bd && placed.every(([x, y]) => Math.hypot(x - p.x, y - p.y) > 70)) { bd = dd; best = p; }
    }
    if (best) {
      placed.push([best.x, best.y]);
      const t = L % 3600 ? `${L / 60}m` : `${L / 3600}h`;
      ctx.font = "700 10px 'Segoe UI', sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const tw = ctx.measureText(t).width + 8;
      ctx.fillStyle = "rgba(4,12,22,.85)"; ctx.fillRect(best.x - tw / 2, best.y - 7, tw, 14);
      ctx.fillStyle = tsHex(L); ctx.fillText(t, best.x, best.y + .5);
    }
  }
  // rupture source
  ctx.beginPath(); let pen = false;
  for (let i = 0; i <= 72; i++) { const p = project(...destination(d.lon, d.lat, i * 5, d.srcKm)); if (!p.visible) { pen = false; continue; } pen ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); pen = true; }
  ctx.setLineDash([4, 4]); ctx.strokeStyle = "#e6fbff"; ctx.lineWidth = 1.2; ctx.stroke(); ctx.setLineDash([]);
  // historical runups for the chosen past tsunami
  const ev = d.histSel, pts = ev && runupCache.get(ev.id);
  for (const c of d.coast) c._vis = false;
  if (pts) {
    for (const p of pts) {
      const s = project(p.lon, p.lat); p._vis = s.visible; if (!s.visible) continue;
      p._x = s.x; p._y = s.y; p._r = clamp(2 + Math.sqrt(p.h) * 1.6, 2, 11);
      ctx.fillStyle = runupHex(p.h); ctx.globalAlpha = .85; ctx.beginPath(); ctx.arc(s.x, s.y, p._r, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1; ctx.strokeStyle = "rgba(4,10,18,.85)"; ctx.lineWidth = .8; ctx.stroke();
    }
    const s = project(ev.lon, ev.lat);
    if (s.visible) { ctx.save(); ctx.translate(s.x, s.y); ctx.rotate(Math.PI / 4); ctx.fillStyle = "#fff4d6"; ctx.strokeStyle = "#0b1320"; ctx.lineWidth = 1.5; ctx.fillRect(-5, -5, 10, 10); ctx.strokeRect(-5, -5, 10, 10); ctx.restore(); }
    return;
  }
  // coastal arrival markers: threat-zone cities first, then the earliest arrivals
  const boxes = [], list = [...(tsuCity ? [tsuCity] : []), ...d.coast.filter((c) => c.threat), ...d.coast.filter((c) => !c.threat)].slice(0, 60);
  ctx.font = "600 10px 'Segoe UI', sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
  let shown = 0;
  for (const c of new Set(list)) {
    const p = project(c.lon, c.lat); if (!p.visible) continue;
    c._vis = true; c._x = p.x; c._y = p.y; c._r = 4;
    ctx.fillStyle = tsHex(c.t); ctx.strokeStyle = c.threat ? "#ff5a55" : "rgba(4,10,18,.9)"; ctx.lineWidth = c.threat ? 1.8 : 1;
    ctx.beginPath(); ctx.arc(p.x, p.y, 3.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    if (shown >= 14 && c !== tsuCity) continue;
    const t = `${c.name} · ${fmtHM(c.t)}`, tw = ctx.measureText(t).width + 10, x = p.x + 7;
    if (c !== tsuCity && boxes.some((b) => x < b[0] + b[2] && x + tw > b[0] && Math.abs(p.y - b[1]) < 16)) continue;
    boxes.push([x, p.y, tw]); shown++;
    ctx.fillStyle = "rgba(4,12,22,.88)"; ctx.fillRect(x, p.y - 8, tw, 16);
    ctx.strokeStyle = c.threat ? "rgba(255,90,85,.9)" : "rgba(95,215,255,.55)"; ctx.lineWidth = 1; ctx.strokeRect(x + .5, p.y - 7.5, tw - 1, 15);
    ctx.fillStyle = "#e6f6ff"; ctx.fillText(t, x + 5, p.y + .5);
    if (c === tsuCity) { ctx.strokeStyle = "#f0cf83"; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p.x, p.y, 9, 0, Math.PI * 2); ctx.stroke(); }
  }
}
// moving wavefront (live or replay), drawn on the animated canvas
function drawTsuFront() {
  if (!tsu || !layers.ts || selected?.id !== tsu.id || tsu.histSel) return;
  const d = tsu, cap = d.thr.cap * 3600, T = tsuNow(d);
  if (tsuPlay?.id === d.id && T >= cap) { tsuPlay = null; renderTsunami(); return; }
  if (T == null) return;
  const q = Math.max(30, cap / 480), L = Math.max(q, Math.round(T / q) * q);
  let s = d.fronts.get(L);
  if (!s) { s = tsuContour(d.T, L); d.fronts.set(L, s); if (d.fronts.size > 600) d.fronts.delete(d.fronts.keys().next().value); }
  qctx.lineJoin = qctx.lineCap = "round";
  tsuSegs(qctx, s);
  qctx.strokeStyle = "rgba(95,215,255,.28)"; qctx.lineWidth = 7; qctx.stroke();
  qctx.strokeStyle = "#e9fdff"; qctx.lineWidth = 1.8; qctx.stroke();
  for (const c of d.coast) {
    if (!c._vis || c.t > T) continue;
    const since = (T - c.t) / (cap * .05); if (since > 1) continue;
    qctx.globalAlpha = 1 - since; qctx.strokeStyle = c.threat ? "#ff5a55" : TS_C; qctx.lineWidth = 2;
    qctx.beginPath(); qctx.arc(c._x, c._y, 4 + since * 22, 0, Math.PI * 2); qctx.stroke(); qctx.globalAlpha = 1;
  }
  const now = performance.now();
  if (now - tsuClockAt > 200) { tsuClockAt = now; const el = $("ts-clock"); if (el && tsuPlay) el.innerHTML = `T+<b>${fmtHM(T)}</b> · ${d.coast.filter((c) => c.t <= T).length}/${d.coast.length} cities reached`; }
}
function pickTsu(x, y) {
  if (!tsu || !layers.ts || selected?.id !== tsu.id) return null;
  const pool = tsu.histSel ? runupCache.get(tsu.histSel.id) || [] : tsu.coast;
  let best = null, bd = Infinity;
  for (const p of pool) { if (!p._vis) continue; const d = Math.hypot(p._x - x, p._y - y); if (d <= Math.max(p._r + 3, 7) && d < bd) { bd = d; best = p; } }
  return best;
}
function tsuTip(p) {
  return tsu.histSel
    ? `<b style="color:${runupHex(p.h)}">${p.h.toFixed(1)} m</b> ${esc(p.name)}<small>${esc(p.country)} · ${Math.round(p.km).toLocaleString()} km from source${p.tt != null ? ` · arrived after ${fmtHM(p.tt * 60)}` : ""}${p.deaths ? ` · ${fmtPop(p.deaths)} deaths` : ""} · ${tsu.histSel.year}</small>`
    : `<b style="color:${tsHex(p.t)}">${fmtHM(p.t)}</b> ${esc(p.name)}<small>${esc(p.country)} · ${Math.round(p.km).toLocaleString()} km · pop. ${fmtPop(p.pop)}${p.threat ? " · in threat zone" : ""}</small>`;
}
async function loadTsuAlerts() {
  try {
    const r = await fetch("https://api.weather.gov/alerts/active?event=Tsunami%20Warning,Tsunami%20Advisory,Tsunami%20Watch");
    if (!r.ok) throw new Error("HTTP " + r.status);
    tsuAlerts = ((await r.json()).features || []).map((f) => ({ ev: f.properties.event, area: f.properties.areaDesc, sent: Date.parse(f.properties.sent) }));
  } catch (err) { console.warn("NWS tsunami alerts:", err.message); }
  const pill = $("ts-pill");
  if (pill) { pill.hidden = !tsuAlerts.length; pill.querySelector("span").textContent = `${tsuAlerts.length} tsunami ${tsuAlerts.length > 1 ? "alerts" : "alert"}`; }
  if (tsu) renderTsunami();
}

// ---------- aftershock forecast: USGS OAF product, or a Reasenberg–Jones fit to the aftershocks so far ----------
const DAY = 864e5, AFT_PRIOR = { a: -2.5, b: 1, p: .98, c: .018 }, AFT_COLOR = "#e3b6ff";
const aftCache = new Map();
let aft = null, aftWin = 1;
function rjCount(m, M, t1, t2) {
  const { a, b, p, c } = m, J = Math.abs(1 - p) < 1e-6 ? Math.log((t2 + c) / (t1 + c)) : ((t2 + c) ** (1 - p) - (t1 + c) ** (1 - p)) / (1 - p);
  return 10 ** (a + b * (m.Mm - M)) * J;
}
function poissonQ(mu, q) {
  if (mu > 60) return Math.max(0, Math.round(mu + Math.sqrt(mu) * (q < .5 ? -1.96 : q > .5 ? 1.96 : 0)));
  let k = 0, pk = Math.exp(-mu), cdf = pk;
  while (cdf < q && k < 999) { k++; pk *= mu / k; cdf += pk; }
  return k;
}
function modelWindows(m, t0) {
  const now = Date.now(), ts = (now - t0) / DAY;
  return [["1 Day", 1], ["1 Week", 7], ["1 Month", 30], ["1 Year", 365]].map(([label, d]) => ({
    label, start: now, end: now + d * DAY,
    bins: [3, 4, 5, 6, 7, 8].filter((M) => M <= m.Mm + 1).map((M) => { const mu = rjCount(m, M, ts, ts + d); return { M, p: 1 - Math.exp(-mu), med: poissonQ(mu, .5), lo: poissonQ(mu, .025), hi: poissonQ(mu, .975) }; }),
    above: { M: m.Mm, p: 1 - Math.exp(-rjCount(m, m.Mm, ts, ts + d)) },
  }));
}
async function loadAftershocks(e, det) {
  const M = e.properties.mag, [lon, lat] = e.geometry.coordinates, t0 = e.properties.time, key = e.id + ":" + e.properties.updated;
  if (!(M >= 5) || Date.now() - t0 > 365 * DAY) { aft = null; if ($("aftershock")) $("aftershock").innerHTML = ""; requestFrame(); return; }
  const hit = aftCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60e3) { if (selected?.id === e.id) { aft = hit; renderAftershock(); requestFrame(); } return; }
  if (!aft && $("aftershock")) $("aftershock").innerHTML = `<p class="muted">Loading aftershock forecast…</p>`;
  let fc = null;
  const fcUrl = det?.properties?.products?.oaf?.[0]?.contents?.["forecast.json"]?.url;
  if (fcUrl) try { const r = await fetch(fcUrl); if (r.ok) fc = await r.json(); } catch { }
  const usNet = !e._prelim && !e._sim && !!e.properties.net && e.properties.net !== "us";
  const R = +fc?.model?.parameters?.regionRadius || clamp(10 ** (-2.44 + .59 * M) * (M >= 7 ? 2 : 1), 10, 400);
  const Mc = +fc?.model?.parameters?.Mcat || (usNet ? 2.5 : 4);
  let obs = [];
  if (!e._prelim && !e._sim) try {
    const q = `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=${new Date(t0 + 1000).toISOString()}&latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&maxradiuskm=${R.toFixed(1)}&minmagnitude=${usNet ? 2.5 : 3}&orderby=time-asc&limit=3000`;
    const r = await fetch(q);
    if (r.ok) obs = (await r.json()).features.filter((f) => f.id !== e.id && f.properties.mag != null)
      .map((f) => ({ id: f.id, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], mag: f.properties.mag, t: f.properties.time, place: f.properties.place }));
  } catch { }
  // Bayesian-style blend of a generic prior with the sequence's own productivity
  const ts = (Date.now() - t0) / DAY, tmin = .02, prior = { ...AFT_PRIOR, Mm: M };
  const n = obs.filter((q) => q.mag >= Mc && (q.t - t0) / DAY >= tmin).length;
  let model = prior;
  if (ts > tmin && n) { const aFit = Math.log10(n / rjCount({ ...prior, a: 0, Mm: Mc }, Mc, tmin, ts)) - prior.b * (M - Mc); model = { ...prior, a: (prior.a * 5 + aFit * n) / (5 + n) }; }
  const windows = fc?.forecast?.length ? fc.forecast.map((w) => ({ label: w.label, start: w.timeStart, end: w.timeEnd,
    bins: w.bins.map((b) => ({ M: b.magnitude, p: b.probability, med: b.median, lo: b.p95minimum, hi: b.p95maximum })),
    above: w.aboveMainshockMag ? { M: w.aboveMainshockMag.magnitude, p: w.aboveMainshockMag.probability } : null })) : null;
  const data = { id: e.id, at: Date.now(), kind: windows ? "usgs" : "model", prelim: !!e._prelim, lon, lat, t0, M, R, Mc, obs, fit: n, model, windows,
    fc: fc && { created: fc.creationTime, next: fc.nextForecastTime, name: fc.model?.name, text: fc.injectableText } };
  aftCache.set(key, data);
  if (selected?.id !== e.id) return;
  aft = data; renderAftershock(); requestFrame();
}
const pct = (p) => p >= .995 ? ">99%" : p >= .01 ? Math.round(p * 100) + "%" : p >= .001 ? "<1%" : "<0.1%";
const probColor = (p) => p >= .5 ? "#ff5a55" : p >= .1 ? "#f19a4a" : p >= .01 ? "#f2d45c" : "#7fcf8f";
function aftChart(a, w) {
  const W = 340, H = 118, L = 26, B = 18, now = Date.now(), lg = (t) => Math.log10(Math.max(t, 600e3) / DAY);
  const xMin = lg(600e3), xMax = Math.max(lg(w.end - a.t0), lg(now - a.t0) + .3), mMin = Math.min(3, ...a.obs.map((q) => q.mag)), mMax = a.M + .2;
  const X = (t) => L + (lg(t) - xMin) / (xMax - xMin) * (W - L - 6), Y = (m) => 6 + (mMax - m) / (mMax - mMin) * (H - B - 6);
  const ticks = [["1h", 3600e3], ["1d", DAY], ["1w", 7 * DAY], ["1mo", 30 * DAY], ["1y", 365 * DAY]].filter(([, t]) => lg(t) <= xMax);
  const mt = []; for (let m = Math.ceil(mMin); m <= mMax; m++) mt.push(m);
  const x0 = X(Math.max(w.start - a.t0, 600e3)), x1 = X(w.end - a.t0), xn = X(now - a.t0);
  return `<svg class="aft-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Aftershocks over time">
    <rect x="${x0.toFixed(1)}" y="6" width="${Math.max(2, x1 - x0).toFixed(1)}" height="${H - B - 6}" fill="${AFT_COLOR}" fill-opacity=".1"/>
    <text x="${((x0 + x1) / 2).toFixed(1)}" y="15" class="t-win">forecast window</text>
    ${mt.map((m) => `<line x1="${L}" x2="${W - 6}" y1="${Y(m).toFixed(1)}" y2="${Y(m).toFixed(1)}" class="g"/><text x="${L - 4}" y="${(Y(m) + 3).toFixed(1)}" class="t-y">M${m}</text>`).join("")}
    ${ticks.map(([l, t]) => `<line x1="${X(t).toFixed(1)}" x2="${X(t).toFixed(1)}" y1="6" y2="${H - B}" class="g"/><text x="${X(t).toFixed(1)}" y="${H - 5}" class="t-x">${l}</text>`).join("")}
    <line x1="${xn.toFixed(1)}" x2="${xn.toFixed(1)}" y1="4" y2="${H - B}" class="now"/><text x="${(xn - 3).toFixed(1)}" y="${H - B - 4}" class="t-now">now</text>
    ${a.obs.map((q) => `<circle cx="${X(q.t - a.t0).toFixed(1)}" cy="${Y(q.mag).toFixed(1)}" r="${clamp(1.2 + (q.mag - 3) * 1.1, 1.2, 6).toFixed(1)}" fill="${magColor(q.mag)}" fill-opacity=".85"/>`).join("")}
    <path d="M${L + 2} ${Y(a.M).toFixed(1)} l4 -6 l4 6 l-4 6z" fill="#fff4d6"/><text x="${L + 12}" y="${(Y(a.M) + 3).toFixed(1)}" class="t-main">mainshock M${a.M.toFixed(1)}</text>
  </svg>`;
}
function renderAftershock() {
  const el = $("aftershock");
  if (!el || !aft || selected?.id !== aft.id) return;
  const a = aft, wins = a._wins = a.windows || modelWindows(a.model, a.t0), w = wins[clamp(aftWin, 0, wins.length - 1)];
  const span = w.label.replace(/^1 /, "next ").toLowerCase(), key = w.bins.find((b) => b.M === 5) || w.bins.at(-1);
  const h = [`<div class="exp-head"><h4>Aftershock forecast</h4><span class="exp-src${a.kind === "model" ? " est" : ""}">${a.kind === "usgs" ? "USGS operational forecast" : "QuakeCiv estimate · not USGS"}</span></div>`];
  h.push(`<div class="aft-win">${wins.map((x, i) => `<button data-win="${i}" class="${x === w ? "active" : ""}">${esc(x.label.replace(/^1 /, ""))}</button>`).join("")}</div>`);
  h.push(`<div class="aft-hero" style="--pc:${probColor(key.p)}"><b>${pct(key.p)}</b><span>chance of an <strong>M${key.M}+</strong> aftershock in the ${esc(span)}${key.p >= .002 && key.p < .5 ? ` · about 1 in ${Math.round(1 / key.p)}` : ""}</span></div>`);
  h.push(`<div class="aft-rows">${w.bins.map((b) => `<div class="aft-row"><i>M${b.M}+</i><em><u style="width:${Math.max(1.5, b.p * 100).toFixed(1)}%;background:${probColor(b.p)}"></u></em><b>${pct(b.p)}</b><small>${b.hi ? `${b.lo === b.hi ? b.lo : b.lo + "–" + b.hi} expected` : "none expected"}</small></div>`).join("")}
    ${w.above ? `<div class="aft-row above"><i>M${w.above.M.toFixed(1)}+</i><em><u style="width:${Math.max(1.5, w.above.p * 100).toFixed(1)}%;background:${probColor(w.above.p)}"></u></em><b>${pct(w.above.p)}</b><small>larger than this quake</small></div>` : ""}</div>`);
  if (a.windows && w.end < Date.now()) h.push(`<p class="muted">This forecast window has ended; USGS issues updates as the sequence evolves.</p>`);
  const counts = [3, 4, 5, 6, 7].filter((M) => M < a.M && M >= Math.floor(a.Mc)).map((M) => [M, a.obs.filter((q) => q.mag >= M).length]);
  if (!a.prelim) {
    h.push(`<h4>Aftershocks so far · within ${Math.round(a.R)} km</h4><div class="aft-counts">${counts.map(([M, n]) => `<div><b>${n}</b><span>M${M}+</span></div>`).join("")}</div>`);
    h.push(aftChart(a, w));
    const big = [...a.obs].sort((x, y) => y.mag - x.mag).slice(0, 3);
    if (big.length) h.push(`<ul class="exp-hist">${big.map((q) => `<li><button data-aft="${esc(q.id)}" data-fly="${q.lon},${q.lat}"><b>M${q.mag.toFixed(1)} · ${ageText(q.t - a.t0)} after</b><span>${esc(q.place || "")}</span></button></li>`).join("")}</ul>`);
  }
  h.push(`<p class="muted">${a.kind === "usgs"
    ? `${esc(a.fc?.name || "USGS model")} · issued ${agoText(Date.now() - a.fc.created)}${a.fc.next > Date.now() ? ` · next update ${fmtShort(a.fc.next)}` : ""}`
    : `Reasenberg–Jones (1989) aftershock model with a generic global prior${a.fit ? `, fitted to ${a.fit} aftershocks M${a.Mc}+ so far` : a.prelim ? ` (no catalog data yet)` : ""}. Rough guide only; aftershocks can occur anywhere near the rupture.`}</p>`);
  el.innerHTML = h.join("");
  el.querySelectorAll("[data-win]").forEach((b) => b.addEventListener("click", () => { aftWin = +b.dataset.win; renderAftershock(); requestFrame(); }));
  el.querySelectorAll("[data-fly]").forEach((b) => b.addEventListener("click", () => { const [lo, la] = b.dataset.fly.split(",").map(Number); flyTo(lo, la, Math.min(zoom, .25)); }));
}
function drawAftershocks() {
  if (!aft || !layers.aft || selected?.id !== aft.id || !aft._wins) return;
  const ctx = sctx, c = project(aft.lon, aft.lat), ring = Array.from({ length: 91 }, (_, i) => project(...destination(aft.lon, aft.lat, i * 4, aft.R)));
  const w = aft._wins[clamp(aftWin, 0, aft._wins.length - 1)], b5 = w.bins.find((b) => b.M === 5) || w.bins.at(-1);
  if (c.visible) {
    const rpx = radiusPx() * aft.R / 6371, g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, rpx);
    g.addColorStop(0, "rgba(227,182,255,.16)"); g.addColorStop(1, "rgba(227,182,255,.02)");
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(c.x, c.y, rpx, 0, Math.PI * 2); ctx.fill();
  }
  ctx.beginPath(); let pen = false, top = null;
  for (const p of ring) { if (!p.visible) { pen = false; continue; } pen ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); pen = true; if (!top || p.y < top.y) top = p; }
  ctx.setLineDash([9, 6]); ctx.strokeStyle = "rgba(4,10,18,.6)"; ctx.lineWidth = 3.4; ctx.stroke();
  ctx.strokeStyle = AFT_COLOR; ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
  const now = Date.now(), k = clamp(Math.sqrt(magnification()) * .5, .7, 1.4);
  for (const q of aft.obs) {
    const p = project(q.lon, q.lat); if (!p.visible) continue;
    const fresh = now - q.t < DAY, r = clamp(1.2 + (q.mag - 2.5) * 1.2, 1.4, 7) * k;
    ctx.globalAlpha = fresh ? .95 : .7; ctx.fillStyle = fresh ? "#fff4d6" : AFT_COLOR;
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1; ctx.strokeStyle = "rgba(10,6,20,.8)"; ctx.lineWidth = .8; ctx.stroke();
  }
  if (top) {
    const t = `AFTERSHOCK ZONE · M${b5.M}+ ${pct(b5.p)} ${w.label.replace(/^1 /, "next ").toUpperCase()}`;
    ctx.font = "600 9px 'Segoe UI', sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const tw = ctx.measureText(t).width + 12, y = Math.max(14, top.y - 2);
    ctx.fillStyle = "rgba(14,8,26,.9)"; ctx.fillRect(top.x - tw / 2, y - 8, tw, 16);
    ctx.strokeStyle = AFT_COLOR; ctx.lineWidth = 1; ctx.strokeRect(top.x - tw / 2 + .5, y - 7.5, tw - 1, 15);
    ctx.fillStyle = AFT_COLOR; ctx.fillText(t, top.x, y + .5);
  }
}

// ---------- waves across America: P / S / surface-wave replay with an early-warning lesson ----------
// Approximate surface-focus travel times in seconds (IASP91/Jeffreys–Bullen style); Pdiff/PKP and Sdiff beyond 100°.
const TT_D = [2, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100, 110, 120, 130, 140, 145, 150, 160, 170, 180];
const TT_P = [33, 76, 146, 212, 276, 330, 373, 417, 458, 499, 538, 573, 607, 640, 671, 700, 727, 754, 779, 802, 824, 868, 912, 957, 1002, 1175, 1185, 1198, 1207, 1212];
const TT_S = [59, 135, 256, 375, 490, 585, 673, 755, 831, 905, 974, 1040, 1103, 1162, 1219, 1270, 1319, 1365, 1409, 1452, 1494, 1577, 1660, 1743, 1826, 1868, 1909, 1992, 2075, 2158];
const KM_DEG = 111.195, SURF_V = 3.6, ALERT_PROC = 5, WAVE_SPEEDS = [1, 10, 30, 60, 120, 240];
const WAVE_C = { P: "#7fe3ff", S: "#ffb05c", R: "#ff6b5e" }, WAVE_NAME = { P: "P WAVE", S: "S WAVE", R: "SURFACE WAVES" };
const US_WATCH = ["Los Angeles", "San Francisco", "Seattle", "Portland", "Anchorage", "Honolulu", "Salt Lake City", "Las Vegas", "Denver", "Houston", "Memphis", "St. Louis", "Chicago", "Washington, D.C.", "New York", "Miami", "San Juan"];
let wave = null, waveRaf = 0, stations = null, stationsLoading = false, waveHudAt = 0, waveSeeking = false;
function ttTable(T, d) {
  if (d <= TT_D[0]) return T[0] * d / TT_D[0];
  for (let i = 1; i < TT_D.length; i++) if (d <= TT_D[i]) return T[i - 1] + (T[i] - T[i - 1]) * (d - TT_D[i - 1]) / (TT_D[i] - TT_D[i - 1]);
  return T.at(-1);
}
function travel(ph, d, h) {
  if (ph === "R") return d * KM_DEG / SURF_V;
  const P = ph === "P", v = P ? 6.2 + h * .006 : 3.6 + h * .0033, near = Math.hypot(d * KM_DEG, h) / v;
  if (d <= 1.5) return near;
  const far = Math.max(ttTable(P ? TT_P : TT_S, d) - h / (P ? 10 : 5.5), h / v);
  return d >= 3 ? far : near + (far - near) * (d - 1.5) / 1.5;
}
function frontDeg(ph, T, h) {
  if (T <= travel(ph, 0, h)) return 0;
  if (T >= travel(ph, 180, h)) return 180;
  let lo = 0, hi = 180;
  for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; travel(ph, m, h) < T ? lo = m : hi = m; }
  return lo;
}
const fmtDur = (s) => { s = Math.max(0, Math.round(s)); return s < 60 ? s + "s" : s < 3600 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; };
const normName = (n) => n.replace(/\s+/g, " ");
async function loadStations() {
  if (stations || stationsLoading) return;
  stationsLoading = true;
  try {
    const since = new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10), seen = new Set();
    const r = await fetch(`https://service.iris.edu/fdsnws/station/1/query?net=IU,II,US&level=station&format=text&endafter=${since}`);
    stations = !r.ok ? [] : (await r.text()).split("\n").filter((l) => l && l[0] !== "#").map((l) => l.split("|"))
      .filter((c) => !seen.has(c[0] + c[1]) && seen.add(c[0] + c[1])).map((c) => ({ net: c[0], sta: c[1], lat: +c[2], lon: +c[3] })).filter((s) => isFinite(s.lat) && isFinite(s.lon));
  } catch { stations = []; } finally { stationsLoading = false; }
  if (wave) { prepStations(wave); renderWaves(); }
  requestFrame();
}
function prepStations(w) {
  if (!stations) return;
  const reach = w.M >= 5.5 ? 180 : w.M >= 4.5 ? 90 : w.M >= 3.5 ? 20 : 6;
  w.sta = stations.map((s) => { const d = arcDegrees(w.lon, w.lat, s.lon, s.lat); return { ...s, d, P: travel("P", d, w.h) }; }).filter((s) => s.d <= reach);
  w.reach = reach;
}
function waveSetup(e) {
  const [lon, lat, depth] = e.geometry.coordinates, M = e.properties.mag || 0, h = Math.max(0, depth || 0);
  const tAlert = travel("P", 15 / KM_DEG, h) + ALERT_PROC;
  let lo = 0, hi = 6; for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; travel("S", m, h) < tAlert ? lo = m : hi = m; }
  const mk = (name, country, clon, clat, us) => {
    const d = arcDegrees(lon, lat, clon, clat), km = d * KM_DEG, S = travel("S", d, h);
    return { name: normName(name), country, lon: clon, lat: clat, d, km, us, P: travel("P", d, h), S, R: travel("R", d, h), warn: S - tAlert, mmi: ipe(M, km, h) };
  };
  const list = [], have = new Set();
  for (const n of US_WATCH) {
    const c = cities.find(([name, country]) => normName(name) === n && /United States|Puerto Rico/.test(country));
    if (c) { list.push(mk(c[0], c[1], c[4], c[5], true)); have.add(n); }
  }
  for (const c of nearestCities(lon, lat, 3)) if (!have.has(normName(c.name))) {
    const row = cities.find(([name, country]) => name === c.name && country === c.country);
    if (row) list.push(mk(row[0], row[1], row[4], row[5], /United States|Puerto Rico/.test(row[1])));
  }
  list.sort((a, b) => a.d - b.d);
  const tEnd = Math.min(travel("R", 180, h), Math.max(...list.map((c) => c.R), travel("S", 20, h)) + 60);
  const w = { id: e.id, lon, lat, h, M, t0: e.properties.time, tAlert, blindKm: lo * KM_DEG, cities: list, tEnd, sta: null, reach: 0,
    speed: [1, 10, 30, 60, 120, 240].find((x) => tEnd / x <= 45) || 240, mode: "idle", playing: false, base: 0, perf: 0, userCam: false };
  prepStations(w);
  return w;
}
function waveT() {
  if (!wave) return 0;
  if (wave.mode === "live") return (Date.now() - wave.t0) / 1000;
  return wave.playing ? Math.min(wave.tEnd, wave.base + (performance.now() - wave.perf) / 1000 * wave.speed) : wave.base;
}
const waveSim = () => wave?.mode === "live" ? 1 : wave?.speed || 1;
function startWave({ at = 0, follow = true } = {}) {
  if (!wave) return;
  cancelAutoClose(); loadStations();
  Object.assign(wave, { mode: "replay", playing: true, base: clamp(at, 0, wave.tEnd), perf: performance.now(), userCam: !follow });
  if (follow) stopFlight();
  showWaveHud(); renderWaves(); kickWave();
}
function stopWave() {
  if (!wave) return;
  wave.mode = "idle"; wave.playing = false;
  $("wave-hud").hidden = true; renderWaves(); requestFrame();
  if (selected) armAutoClose();
}
function clearWave() { wave = null; if (waveRaf) cancelAnimationFrame(waveRaf); waveRaf = 0; $("wave-hud").hidden = true; }
function kickWave() { if (!waveRaf) waveRaf = requestAnimationFrame(waveLoop); }
function waveLoop(now) {
  waveRaf = 0;
  if (!wave || wave.mode === "idle" || selected?.id !== wave.id) return;
  const T = waveT();
  if (wave.mode === "live" && T >= wave.tEnd) { stopWave(); return; }
  if (wave.mode === "replay" && wave.playing && T >= wave.tEnd) { wave.base = wave.tEnd; wave.playing = false; updateWaveHud(T, true); if (selected) armAutoClose(); }
  if (!wave.userCam && !flight && !drag) waveCamera(T);
  if (now - waveHudAt > 90) { waveHudAt = now; updateWaveHud(T); }
  waveRaf = requestAnimationFrame(waveLoop);
}
// camera rides the wavefront: zoom out with the S wave, then swing toward North America
function waveCamera(T) {
  const dP = frontDeg("P", T, wave.h), dS = frontDeg("S", T, wave.h);
  const span = clamp(2 * Math.max(dS * 1.3, dP * .75, 1.2), 2.4, 200), tz = clamp(3.15 * .31 * span * rad / .62, ZOOM_MIN, ZOOM_HOME);
  const f = clamp((dP - 30) / 70, 0, 1) * (arcDegrees(wave.lon, wave.lat, -100, 40) > 25 ? 1 : 0);
  const v = (lo, la) => [Math.cos(la * rad) * Math.cos(lo * rad), Math.cos(la * rad) * Math.sin(lo * rad), Math.sin(la * rad)];
  const a = v(wave.lon, wave.lat), b = v(-100, 40), m = a.map((x, i) => x * (1 - f) + b[i] * f), n = Math.hypot(...m) || 1;
  const tLon = Math.atan2(m[1], m[0]) / rad, tLat = clamp(Math.asin(m[2] / n) / rad, -70, 70);
  const dLon = ((tLon - centerLon) % 360 + 540) % 360 - 180, k = .07;
  if (Math.abs(dLon) + Math.abs(tLat - centerLat) + Math.abs(tz - zoom) * 20 < .01) return;
  centerLon += dLon * k; centerLat += (tLat - centerLat) * k; zoom += (tz - zoom) * k;
  requestFrame();
}
function ringPts(lon, lat, deg, step = 3) { return Array.from({ length: 360 / step + 1 }, (_, i) => project(...destination(lon, lat, i * step, deg * KM_DEG))); }
function strokeRing(ctx, pts) {
  ctx.beginPath(); let pen = false, top = null;
  for (const p of pts) {
    if (!p.visible) { pen = false; continue; }
    pen ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); pen = true;
    if (p.x > 40 && p.x < stage.clientWidth - 40 && p.y > 22 && p.y < stage.clientHeight - 22 && (!top || p.y < top.y)) top = p;
  }
  return top;
}
function waveTag(ctx, x, y, text, color) {
  ctx.font = "700 9px 'Segoe UI', sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const tw = ctx.measureText(text).width + 12;
  y = clamp(y, 12, stage.clientHeight - 12); x = clamp(x, tw / 2 + 4, stage.clientWidth - tw / 2 - 4);
  ctx.fillStyle = "rgba(4,10,18,.86)"; ctx.fillRect(x - tw / 2, y - 8, tw, 16);
  ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.strokeRect(x - tw / 2 + .5, y - 7.5, tw - 1, 15);
  ctx.fillStyle = color; ctx.fillText(text, x, y + .5);
}
function drawWaves() {
  if (!wave || wave.mode === "idle" || selected?.id !== wave.id) return;
  const ctx = qctx, T = waveT(), sim = waveSim(), R = radiusPx();
  if (wave.blindKm > .5) {
    const rpx = R * wave.blindKm / 6371, c = project(wave.lon, wave.lat);
    if (c.visible && rpx > 1.5) {
      ctx.fillStyle = "rgba(255,60,60,.16)"; ctx.beginPath(); ctx.arc(c.x, c.y, rpx, 0, Math.PI * 2); ctx.fill();
      ctx.setLineDash([4, 4]); ctx.strokeStyle = "rgba(255,110,110,.85)"; ctx.lineWidth = 1.2; ctx.stroke(); ctx.setLineDash([]);
      if (rpx > 26) waveTag(ctx, c.x, c.y + rpx + 11, "BLIND ZONE · NO WARNING", "#ff8a80");
    }
  }
  const tags = [];
  for (const ph of ["R", "S", "P"]) {
    const d = frontDeg(ph, T, wave.h);
    if (d <= .02 || d >= 179.9) continue;
    if (ph === "R" && wave.h > 300) ctx.globalAlpha = .4;
    const pts = ringPts(wave.lon, wave.lat, d, d > 20 ? 2 : 4), col = WAVE_C[ph];
    let top = strokeRing(ctx, pts);
    ctx.strokeStyle = col; ctx.globalAlpha *= ph === "R" ? .18 : .22; ctx.lineWidth = ph === "R" ? 14 : 8; ctx.stroke();
    ctx.globalAlpha = ph === "R" && wave.h > 300 ? .4 : 1; ctx.lineWidth = ph === "P" ? 1.4 : ph === "S" ? 2 : 2.6; ctx.stroke();
    ctx.globalAlpha = 1;
    if (top) tags.push([top, ph]);
  }
  for (const [top, ph] of tags) waveTag(ctx, top.x, top.y - 12 - (ph === "P" ? 0 : ph === "S" ? 0 : 0), WAVE_NAME[ph], WAVE_C[ph]);
  if (wave.sta) for (const s of wave.sta) {
    const p = project(s.lon, s.lat); if (!p.visible) continue;
    const hit = T >= s.P, since = (T - s.P) / sim;
    ctx.fillStyle = hit ? WAVE_C.P : "rgba(190,205,220,.38)";
    ctx.beginPath(); ctx.moveTo(p.x, p.y - 3.6); ctx.lineTo(p.x + 3.2, p.y + 2.4); ctx.lineTo(p.x - 3.2, p.y + 2.4); ctx.closePath(); ctx.fill();
    if (hit && since < 1.6) { ctx.strokeStyle = WAVE_C.P; ctx.globalAlpha = 1 - since / 1.6; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(p.x, p.y, 4 + since * 14, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1; }
  }
  const boxes = [], lead = Math.max(60, 5 * sim), tail = Math.max(90, 8 * sim);
  for (const c of wave.cities) {
    const p = project(c.lon, c.lat); if (!p.visible) continue;
    const st = T < c.P ? 0 : T < c.S ? 1 : 2, col = st === 0 ? "#e9dfc8" : st === 1 ? WAVE_C.P : WAVE_C.S;
    for (const [t0, cc] of [[c.P, WAVE_C.P], [c.S, WAVE_C.S]]) {
      const since = (T - t0) / sim;
      if (since >= 0 && since < 2) { ctx.strokeStyle = cc; ctx.globalAlpha = 1 - since / 2; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p.x, p.y, 5 + since * 22, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1; }
    }
    ctx.fillStyle = col; ctx.strokeStyle = "rgba(4,10,18,.9)"; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(p.x, p.y - 4.5); ctx.lineTo(p.x + 4.5, p.y); ctx.lineTo(p.x, p.y + 4.5); ctx.lineTo(p.x - 4.5, p.y); ctx.closePath(); ctx.fill(); ctx.stroke();
    if (T < c.P - lead || T > c.S + tail) continue;
    const txt = st === 0 ? `${c.name} · P in ${fmtDur(c.P - T)}` : st === 1 ? `${c.name} · S in ${fmtDur(c.S - T)}` : `${c.name} · ${c.mmi >= 2.5 ? "shaking " + ROMAN[clamp(Math.round(c.mmi), 1, 10)] : "not felt"}`;
    ctx.font = "600 10px 'Segoe UI', sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    const tw = ctx.measureText(txt).width + 12, x = p.x + 8, y = p.y;
    if (boxes.some((b) => x < b[0] + b[2] && x + tw > b[0] && y - 9 < b[1] + 18 && y + 9 > b[1])) continue;
    boxes.push([x, y - 9, tw, 18]);
    ctx.fillStyle = "rgba(4,10,18,.88)"; ctx.fillRect(x, y - 9, tw, 18);
    ctx.fillStyle = col; ctx.fillRect(x, y - 9, 2, 18);
    ctx.fillStyle = "#f4ecdc"; ctx.fillText(txt, x + 7, y + .5);
  }
}
function showWaveHud() {
  const hud = $("wave-hud"), e = selected;
  if (!wave || !e) return;
  hud.hidden = false;
  $("wh-title").textContent = `M${wave.M.toFixed(1)} · ${e.properties.place || ""}`;
  $("wh-speeds").innerHTML = WAVE_SPEEDS.concat(WAVE_SPEEDS.includes(wave.speed) ? [] : [wave.speed]).sort((a, b) => a - b)
    .map((s) => `<button data-speed="${s}" class="${s === wave.speed && wave.mode === "replay" ? "active" : ""}">${s}×</button>`).join("");
  updateWaveHud(waveT(), true);
}
function updateWaveHud(T, force) {
  if (!wave || $("wave-hud").hidden) return;
  const live = wave.mode === "live";
  $("wh-tag").textContent = live ? "● LIVE" : "REPLAY"; $("wh-tag").classList.toggle("live", live);
  $("wh-clock").textContent = "T+" + fmtDur(T);
  $("wh-play").textContent = live ? "↺" : wave.playing ? "❚❚" : "▶";
  $("wh-play").title = live ? "Replay from the start" : wave.playing ? "Pause" : "Play";
  if (!waveSeeking) $("wh-seek").value = String(Math.round(clamp(T / wave.tEnd, 0, 1) * 1000));
  $("wh-follow").classList.toggle("active", !wave.userCam);
  const hit = wave.sta ? wave.sta.filter((s) => T >= s.P).length : 0, us = wave.cities.filter((c) => c.us), usP = us.filter((c) => T >= c.P).length, usS = us.filter((c) => T >= c.S).length;
  const next = wave.cities.filter((c) => T < c.S).sort((a, b) => Math.min(a.P > T ? a.P : a.S) - Math.min(b.P > T ? b.P : b.S))[0];
  $("wh-status").innerHTML = `<span><b>${hit}</b>/${wave.sta?.length ?? "…"} stations</span><span>U.S. cities reached: P <b>${usP}</b>/${us.length} · S <b>${usS}</b>/${us.length}</span>${next ? `<span>Next: <b>${esc(next.name)}</b> ${T < next.P ? "P in " + fmtDur(next.P - T) : "S in " + fmtDur(next.S - T)}</span>` : `<span>All tracked cities reached</span>`}`;
  if (force) $("wh-speeds").querySelectorAll("[data-speed]").forEach((b) => b.classList.toggle("active", +b.dataset.speed === wave.speed && !live));
}
function renderWaves() {
  const el = $("waves");
  if (!el || !wave || selected?.id !== wave.id) return;
  const live = wave.mode === "live", run = wave.mode !== "idle", us = wave.cities.filter((c) => c.us), first = us[0];
  const nearest = wave.cities[0], gap = nearest ? nearest.S - nearest.P : 0;
  const h = [`<div class="exp-head"><h4>Waves across America</h4><span class="exp-src est">Approx. travel times</span></div>`];
  h.push(`<div class="wv-cta">${run
    ? `<button class="wv-go stop" data-wv="stop">■ Stop waves</button>${live ? `<button class="wv-go" data-wv="replay">↺ Replay from start</button>` : ""}`
    : `<button class="wv-go" data-wv="replay">▶ Replay the waves</button>`}${live ? `<span class="wv-live">● Waves are crossing the planet right now</span>` : ""}</div>`);
  h.push(`<div class="exp-hero wv-hero">
    <div><b>${wave.blindKm < 1 ? "None" : "~" + Math.round(wave.blindKm) + " km"}</b><span>${wave.blindKm < 1 ? `Blind zone: deep quake, so the S wave takes ${fmtDur(travel("S", 0, wave.h))} to reach the surface` : "Blind zone: S wave beats any alert"}</span></div>
    <div><b>${first ? fmtDur(first.P) : "—"}</b><span>P wave reaches ${first ? esc(first.name) : "the U.S."}${first ? ` · S ${fmtDur(first.S)}` : ""}</span></div>
    <div><b>${nearest ? fmtDur(gap) : "—"}</b><span>P→S gap at ${nearest ? esc(nearest.name) : "nearest city"}</span></div></div>`);
  h.push(`<p class="wv-lesson"><b class="p">P waves</b> (≈6–13 km/s) arrive first as a sharp jolt that seismometers catch. <b class="s">S waves</b> (≈3.5–7 km/s) bring the strong shaking, and <b class="r">surface waves</b> (≈3.6 km/s) roll in last. Early-warning systems like ShakeAlert use the P→S gap: the farther away you are, the more warning you get, but the weaker the shaking.</p>`);
  h.push(`<div class="wv-table"><div class="wv-row head"><span>City</span><span>km</span><span>P</span><span>S</span><span>Warning</span><span>MMI</span></div>${wave.cities.map((c, i) => {
    const felt = c.mmi >= 2.5, warn = c.warn <= 0 ? `<em class="none">none</em>` : `<em class="${felt ? "ok" : "far"}">${fmtDur(c.warn)}</em>`;
    return `<button class="wv-row${c.us ? " us" : ""}" data-wc="${i}" title="Replay just before the P wave reaches ${esc(c.name)}"><span>${esc(c.name)}</span><span>${c.km < 10 ? "<10" : Math.round(c.km).toLocaleString()}</span><span>${fmtDur(c.P)}</span><span>${fmtDur(c.S)}</span>${warn}<span>${felt ? chip(c.mmi, true) : `<small>—</small>`}</span></button>`;
  }).join("")}</div>`);
  h.push(`<p class="muted">Warning = S-wave arrival minus ~${Math.round(wave.tAlert)} s for an early-warning system to detect the quake and send an alert. That applies only where such a system operates (ShakeAlert covers the U.S. West Coast). Travel times come from a standard Earth model, typically within ±5–10%. MMI is a rough model estimate. Seismometers: IRIS/USGS Global Seismographic Network and the U.S. National Network${wave.reach < 180 ? `, shown within ${wave.reach}° because smaller quakes fade with distance` : ""}.</p>`);
  el.innerHTML = h.join("");
  el.querySelectorAll("[data-wv]").forEach((b) => b.addEventListener("click", () => { b.dataset.wv === "stop" ? stopWave() : startWave(); }));
  el.querySelectorAll("[data-wc]").forEach((b) => b.addEventListener("click", () => {
    const c = wave.cities[+b.dataset.wc]; startWave({ at: Math.max(0, c.P - Math.max(15, 6 * wave.speed)), follow: false });
    const v = (lo, la) => [Math.cos(la * rad) * Math.cos(lo * rad), Math.cos(la * rad) * Math.sin(lo * rad), Math.sin(la * rad)];
    const m = v(wave.lon, wave.lat).map((x, i) => x + v(c.lon, c.lat)[i]);
    flyTo(Math.atan2(m[1], m[0]) / rad, Math.atan2(m[2], Math.hypot(m[0], m[1])) / rad, clamp(3.15 * .31 * Math.max(4, c.d * 1.35 + 3) * rad / .62, ZOOM_MIN, ZOOM_HOME));
  }));
}
function setupWaveFor(e) {
  if (wave?.id === e.id) { renderWaves(); return; }
  clearWave();
  if (!cities.length) return;
  wave = waveSetup(e);
  if ((Date.now() - wave.t0) / 1000 < wave.tEnd) { wave.mode = "live"; wave.userCam = true; loadStations(); showWaveHud(); kickWave(); }
  renderWaves();
}
$("wh-close").addEventListener("click", stopWave);
$("wh-play").addEventListener("click", () => {
  if (!wave) return;
  if (wave.mode === "live") return startWave();
  if (wave.playing) { wave.base = waveT(); wave.playing = false; }
  else { if (wave.base >= wave.tEnd) wave.base = 0; wave.perf = performance.now(); wave.playing = true; cancelAutoClose(); }
  updateWaveHud(waveT(), true); kickWave();
});
$("wh-speeds").addEventListener("click", (e) => {
  const b = e.target.closest("[data-speed]"); if (!b || !wave) return;
  if (wave.mode === "live") { wave.mode = "replay"; wave.playing = true; wave.base = waveT(); cancelAutoClose(); }
  wave.base = waveT(); wave.perf = performance.now(); wave.speed = +b.dataset.speed; updateWaveHud(waveT(), true); renderWaves(); kickWave();
});
$("wh-seek").addEventListener("pointerdown", () => { waveSeeking = true; });
$("wh-seek").addEventListener("pointerup", () => { waveSeeking = false; });
$("wh-seek").addEventListener("input", (e) => {
  if (!wave) return;
  if (wave.mode === "live") { wave.mode = "replay"; renderWaves(); }
  wave.base = +e.target.value / 1000 * wave.tEnd; wave.perf = performance.now(); cancelAutoClose(); requestFrame(); kickWave(); updateWaveHud(wave.base, true);
});
$("wh-follow").addEventListener("click", () => { if (!wave) return; wave.userCam = false; stopFlight(); updateWaveHud(waveT(), true); kickWave(); });
// ---------- planet hazards: GDACS (UN/EC) cyclones, volcanoes, floods, droughts, wildfires + quake impact alerts ----------
const GDACS_API = "https://www.gdacs.org/gdacsapi/api/";
const HZ_MS = 20 * 60e3, HZ_RETRY_MS = 5 * 60e3;
const HZ = {
  TC: { name: "Cyclone", plural: "Cyclones", c: "#8fdcff", days: 45 },
  VO: { name: "Volcano", plural: "Volcanoes", c: "#ff7a3d", days: 180 },
  FL: { name: "Flood", plural: "Floods", c: "#5f9dff", days: 30 },
  DR: { name: "Drought", plural: "Droughts", c: "#e0b860", days: 120 },
  WF: { name: "Wildfire", plural: "Wildfires", c: "#ffae3a", days: 10 },
  EQ: { name: "Quake alert", plural: "Quake alerts", c: "#f0cf83", days: 60, alerts: "orange;red" },
};
const HZ_ALERT = { Green: "#5cc98a", Orange: "#f39a3d", Red: "#ff4a4a" };
const HZ_RANK = { Red: 3, Orange: 2, Green: 1 };
const HZ_MEAN = {
  Green: "low humanitarian impact expected.",
  Orange: "moderate impact; national response, possibly international help.",
  Red: "severe impact; international assistance likely needed.",
};
const HZ_TRACK_C = { HU: "#ff5a55", TS: "#f6c453", TD: "#8fdcff" };
const HZ_SVG = {
  TC: `<path d="M10 3.2a6.8 6.8 0 1 0 6.8 6.8"/><path d="M10 6.6a3.4 3.4 0 1 1-3.4 3.4"/><circle cx="10" cy="10" r="1.1" fill="currentColor"/>`,
  VO: `<path d="M3 16.5 7.6 7h4.8l4.6 9.5Z" fill="currentColor" fill-opacity=".25"/><path d="M8.6 5.2c-.6-1.6.8-2.8 2.2-2"/>`,
  FL: `<path d="M2 8c2-2.4 4-2.4 6 0s4 2.4 6 0 3-1.6 4-.8M2 13c2-2.4 4-2.4 6 0s4 2.4 6 0 3-1.6 4-.8"/>`,
  DR: `<circle cx="10" cy="10" r="3.2"/><path d="M10 2.5v2.2M10 15.3v2.2M2.5 10h2.2M15.3 10h2.2M4.7 4.7l1.6 1.6M13.7 13.7l1.6 1.6M4.7 15.3l1.6-1.6M13.7 6.3l1.6-1.6"/>`,
  WF: `<path d="M10 2.4c3.6 4.2 5.2 7.4 3.6 11.2a3.9 3.9 0 0 1-7.2 0C5.3 11 6.4 8.6 8 7c.2 1.6.8 2.6 1.8 3 .3-2.6-.4-4.8.2-7.6Z" fill="currentColor" fill-opacity=".25"/>`,
  EQ: `<path d="M2 10h3.6l1.8-5.4 3 10.8 2.2-7.2 1.2 1.8H18"/>`,
};
const hzIcon = (t) => `<svg class="hz-ico" viewBox="0 0 20 20" aria-hidden="true">${HZ_SVG[t] || HZ_SVG.EQ}</svg>`;
let hazards = [], hzLoaded = 0, hzBusy = false, hzError = "", hzSel = null, hzFilter = "all", hzVersion = 0, hzUserCam = false;
const hzTracks = new Map(), hzImpact = new Map();
const ymd = (t) => new Date(t).toISOString().slice(0, 10);
const gdTime = (s) => s ? Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + "Z") : NaN;
const hzSevShort = (h) => {
  const s = h.sev || {};
  if (h.t === "TC" && s.severity) return [`${Math.round(s.severity)} km/h`, "Max sustained wind"];
  if (h.t === "EQ" && s.severity) return [`M${(+s.severity).toFixed(1)}`, "Magnitude"];
  if (+s.severity > 0 && s.severityunit) return [`${(+s.severity).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${s.severityunit}`, h.t === "DR" || h.t === "WF" ? "Area affected" : "Severity"];
  if (h.t === "VO") return ["Eruption", "Volcanic activity"];
  if (h.t === "FL") return ["Flooding", "River / flash flood"];
  return [s.severitytext ? s.severitytext.replace(/\s+/g, " ").slice(0, 22) : "—", "Severity"];
};
const hzWhere = (h) => { const c = h.country.split(", "); return c.length > 3 ? `${c.slice(0, 2).join(", ")} +${c.length - 2}` : h.country || "—"; };
const hzDays = (h) => Math.max(1, Math.round((h.to - h.from) / DAY) + 1);
function fromGdacs(f) {
  const p = f.properties, [lon, lat] = f.geometry?.coordinates || [];
  if (!isFinite(lon) || !isFinite(lat)) return null;
  return {
    key: p.eventtype + p.eventid, t: p.eventtype, id: p.eventid, ep: p.episodeid, lon, lat,
    name: String(p.eventname ? `${HZ[p.eventtype]?.name || ""} ${p.eventname}` : p.name || p.description || "").replace(/\s+/g, " ").trim(),
    country: String(p.country || (p.affectedcountries || []).map((c) => c.countryname).join(",")).split(",").map((s) => s.trim()).filter(Boolean).join(", "),
    countries: (p.affectedcountries || []).map((c) => c.countryname).filter(Boolean),
    alert: HZ_ALERT[p.alertlevel] ? p.alertlevel : "Green", score: p.alertscore || 0,
    from: gdTime(p.fromdate), to: gdTime(p.todate), current: String(p.iscurrent) === "true",
    sev: p.severitydata, source: p.source, desc: p.htmldescription || p.description || "", url: p.url || {},
  };
}
async function loadHazards(force = false) {
  if (hzBusy || (!force && Date.now() - hzLoaded < HZ_MS)) return;
  hzBusy = true; if (tab === "hazards") renderHazards();
  const now = Date.now();
  const results = await Promise.allSettled(Object.entries(HZ).map(async ([t, cfg]) => {
    const q = `eventlist=${t}&fromdate=${ymd(now - cfg.days * DAY)}&todate=${ymd(now + DAY)}&alertlevel=${cfg.alerts || "green;orange;red"}`;
    const r = await fetch(`${GDACS_API}events/geteventlist/SEARCH?${q}`);
    if (r.status === 204) return [];
    if (!r.ok) throw new Error(`GDACS ${t} HTTP ${r.status}`);
    return ((await r.json()).features || []).map(fromGdacs).filter((h) => h && !(h.t === "WF" && h.alert === "Green" && (h.sev?.severity || 0) < 1e4));
  }));
  const ok = results.filter((r) => r.status === "fulfilled");
  if (ok.length) {
    const byKey = new Map();
    for (const h of ok.flatMap((r) => r.value)) if (!byKey.has(h.key) || byKey.get(h.key).ep < h.ep) byKey.set(h.key, h);
    // keep stale types if their request failed this round
    for (const [i, r] of results.entries()) if (r.status === "rejected") for (const h of hazards) if (h.t === Object.keys(HZ)[i]) byKey.set(h.key, h);
    hazards = [...byKey.values()].sort((a, b) => HZ_RANK[a.alert] - HZ_RANK[b.alert] || a.current - b.current);
    hzVersion++; hzLoaded = Date.now();
    hzError = ok.length < results.length ? "Some GDACS feeds did not respond; showing what loaded." : "";
    if (hzSel) hzSel = hazards.find((h) => h.key === hzSel.key) || hzSel;
    for (const h of hazards) if (h.t === "TC" && h.current) loadTrack(h);
  } else { hzError = "GDACS is not responding. Retrying in 5 minutes."; hzLoaded = Date.now() - HZ_MS + HZ_RETRY_MS; }
  hzBusy = false;
  $("hz-count").textContent = hazards.filter((h) => h.current && h.t !== "EQ").length || "";
  if (tab === "hazards") renderHazards();
  if (tab === "events") renderList();
  requestFrame();
}
function decimate(ring, max = 360) {
  if (ring.length <= max) return ring;
  const step = ring.length / max; return Array.from({ length: max }, (_, i) => ring[Math.floor(i * step)]).concat([ring[ring.length - 1]]);
}
async function loadTrack(h) {
  if (hzTracks.has(h.key) || !h.url.geometry) return hzTracks.get(h.key);
  const job = (async () => {
    const r = await fetch(h.url.geometry);
    if (!r.ok) throw new Error(`GDACS geometry HTTP ${r.status}`);
    const gj = await r.json(), tr = { lines: [], cone: [], winds: [] };
    for (const f of gj.features || []) {
      const g = f.geometry, p = f.properties || {}, cls = String(p.Class || "");
      if (!g) continue;
      const polys = g.type === "Polygon" ? [g.coordinates[0]] : g.type === "MultiPolygon" ? g.coordinates.map((c) => c[0]) : [];
      if (g.type === "LineString" && cls.startsWith("Line_Line")) tr.lines.push({ cat: p.polygonlabel, pts: g.coordinates });
      else if (cls === "Poly_Cones") tr.cone.push(...polys.map((x) => decimate(x)));
      else if (/^Poly_(Green|Orange|Red)$/.test(cls) && /km\/h/.test(p.polygonlabel || "")) tr.winds.push(...polys.map((x) => ({ alert: cls.slice(5), pts: decimate(x) })));
    }
    tr.winds.sort((a, b) => HZ_RANK[a.alert] - HZ_RANK[b.alert]);
    tr.all = tr.lines.flatMap((l) => l.pts);
    return tr;
  })();
  hzTracks.set(h.key, job);
  try { const tr = await job; hzTracks.set(h.key, tr); requestFrame(); return tr; }
  catch (err) { console.warn(err); hzTracks.delete(h.key); return null; }
}
async function loadImpact(h) {
  if (hzImpact.has(h.key)) return hzImpact.get(h.key);
  const job = (async () => {
    const r = await fetch(`${GDACS_API}events/geteventdata?eventtype=${h.t}&eventid=${h.id}`);
    if (!r.ok) throw new Error(`GDACS details HTTP ${r.status}`);
    const res = Object.assign({}, ...[].concat((await r.json()).properties?.impacts || []).map((i) => i?.resource || {}));
    const popOf = async (url) => {
      if (!url) return null;
      const j = await (await fetch(url)).json();
      let best = null;
      for (const d of j.datums || []) for (const dd of d.datum || []) for (const s of dd.scalars?.scalar || [])
        if (/pop/i.test(s.name) && isFinite(+s.value)) best = Math.max(best ?? 0, +s.value);
      return best;
    };
    if (h.t === "TC") { const [hu, ts] = await Promise.all([popOf(res.buffer74).catch(() => null), popOf(res.buffer39).catch(() => null)]); return { hu, ts }; }
    return { pop: await popOf(res.impact).catch(() => null) };
  })();
  hzImpact.set(h.key, job);
  try { const v = await job; hzImpact.set(h.key, v); return v; } catch (err) { hzImpact.delete(h.key); throw err; }
}
function gdacsFor(e) {
  if (e._gdv === hzVersion) return e._gd;
  const [lon, lat] = e.geometry.coordinates, t = e.properties.time;
  e._gd = hazards.find((h) => h.t === "EQ" && Math.abs(h.from - t) < 5 * 60e3 && arcDegrees(lon, lat, h.lon, h.lat) < 1.5) || null;
  e._gdv = hzVersion; return e._gd;
}
const quakeForGdacs = (h) => events.find((e) => gdacsFor(e) === h);
function polyPath(ctx, pts) {
  let pen = false, all = true;
  ctx.beginPath();
  for (const [lo, la] of pts) {
    const p = project(lo, la);
    if (!p.visible) { pen = false; all = false; continue; }
    pen ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); pen = true;
  }
  return all;
}
function drawTrack(ctx, tr, strong) {
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  for (const w of tr.winds) {
    const all = polyPath(ctx, w.pts);
    ctx.globalAlpha = strong ? .2 : .1; ctx.fillStyle = HZ_ALERT[w.alert];
    if (all) { ctx.closePath(); ctx.fill(); }
    ctx.globalAlpha = strong ? .55 : .3; ctx.strokeStyle = HZ_ALERT[w.alert]; ctx.lineWidth = 1; ctx.stroke();
  }
  for (const c of tr.cone) {
    const all = polyPath(ctx, c);
    ctx.globalAlpha = strong ? .1 : .05; ctx.fillStyle = "#e9f6ff";
    if (all) { ctx.closePath(); ctx.fill(); }
    ctx.globalAlpha = strong ? .55 : .3; ctx.setLineDash([4, 4]); ctx.strokeStyle = "#e9f6ff"; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]);
  }
  for (const l of tr.lines) {
    polyPath(ctx, l.pts);
    ctx.globalAlpha = .35; ctx.strokeStyle = "#04080e"; ctx.lineWidth = strong ? 5 : 3.5; ctx.stroke();
    ctx.globalAlpha = strong ? 1 : .75; ctx.strokeStyle = HZ_TRACK_C[l.cat] || HZ_TRACK_C.TD; ctx.lineWidth = strong ? 2.6 : 1.6; ctx.stroke();
  }
  if (strong) for (const l of tr.lines) {
    const [lo, la] = l.pts[0], p = project(lo, la);
    if (!p.visible) continue;
    ctx.globalAlpha = 1; ctx.fillStyle = HZ_TRACK_C[l.cat] || HZ_TRACK_C.TD;
    ctx.beginPath(); ctx.arc(p.x, p.y, 2.6, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
}
function hzGlyph(ctx, h, x, y, r, now) {
  const col = HZ_ALERT[h.alert], tc = HZ[h.t]?.c || "#fff", seed = (h.id % 97) / 97;
  if (h.current && h.alert !== "Green") {
    const ph = ((now / 2200) + seed) % 1;
    const a0 = ctx.globalAlpha;
    ctx.globalAlpha = a0 * (1 - ph) * .8; ctx.strokeStyle = col; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(x, y, r + 2 + ph * r * 2.2, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = a0;
  }
  if (h.t === "EQ") {
    ctx.setLineDash([3, 2.5]); ctx.strokeStyle = col; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(x, y, r + 5, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]); return;
  }
  ctx.fillStyle = "rgba(5,11,19,.82)"; ctx.strokeStyle = col; ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.strokeStyle = tc; ctx.fillStyle = tc; ctx.lineWidth = Math.max(1.1, r * .17); ctx.lineCap = "round";
  const k = r * .72;
  if (h.t === "TC") {
    const a = (now / 700) * (h.lat < 0 ? 1 : -1);
    for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.arc(x, y, k * .78, a + i * 2.094, a + i * 2.094 + 1.25); ctx.stroke(); }
    ctx.beginPath(); ctx.arc(x, y, k * .2, 0, Math.PI * 2); ctx.fill();
  } else if (h.t === "VO") {
    ctx.beginPath(); ctx.moveTo(x - k, y + k * .7); ctx.lineTo(x - k * .25, y - k * .45); ctx.lineTo(x + k * .25, y - k * .45); ctx.lineTo(x + k, y + k * .7); ctx.closePath(); ctx.fill();
    const ph = ((now / 1500) + seed) % 1, a0 = ctx.globalAlpha;
    ctx.globalAlpha = a0 * (1 - ph); ctx.fillStyle = "#ffd9b8";
    ctx.beginPath(); ctx.arc(x + Math.sin(ph * 5) * k * .15, y - k * .55 - ph * k * 1.1, k * (.16 + ph * .22), 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = a0;
  } else if (h.t === "FL") {
    for (const dy of [-.28, .3]) {
      ctx.beginPath();
      for (let i = 0; i <= 10; i++) { const xx = x - k + i * k * .2, yy = y + dy * k * 1.3 + Math.sin(i * 1.25 + now / 280 + seed * 6) * k * .17; i ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy); }
      ctx.stroke();
    }
  } else if (h.t === "DR") {
    ctx.beginPath(); ctx.arc(x, y, k * .38, 0, Math.PI * 2); ctx.fill();
    const a = now / 4000;
    for (let i = 0; i < 8; i++) { const t = a + i * Math.PI / 4; ctx.beginPath(); ctx.moveTo(x + Math.cos(t) * k * .62, y + Math.sin(t) * k * .62); ctx.lineTo(x + Math.cos(t) * k * .95, y + Math.sin(t) * k * .95); ctx.stroke(); }
  } else if (h.t === "WF") {
    const f = 1 + .14 * Math.sin(now / 85 + seed * 40) + .06 * Math.sin(now / 37);
    ctx.beginPath(); ctx.moveTo(x, y - k * f); ctx.quadraticCurveTo(x + k * .85, y + k * .05, x, y + k * .72); ctx.quadraticCurveTo(x - k * .85, y + k * .05, x, y - k * f); ctx.fill();
    ctx.fillStyle = "#fff1c4"; ctx.beginPath(); ctx.moveTo(x, y - k * .1 * f); ctx.quadraticCurveTo(x + k * .35, y + k * .35, x, y + k * .62); ctx.quadraticCurveTo(x - k * .35, y + k * .35, x, y - k * .1 * f); ctx.fill();
  }
}
function drawHazards(now) {
  for (const h of hazards) h._vis = false;
  if (!layers.hz || !hazards.length) return;
  const ctx = qctx, scale = clamp(Math.sqrt(magnification()) * .85, 1.1, 1.6);
  for (const h of hazards) {
    if (h.t !== "TC" || !(h.current || hzSel?.key === h.key)) continue;
    const tr = hzTracks.get(h.key);
    if (tr && !(tr instanceof Promise)) drawTrack(ctx, tr, hzSel?.key === h.key);
  }
  for (const h of hazards) {
    if (!hzInScope(h) && hzSel?.key !== h.key) continue;
    const p = project(h.lon, h.lat);
    if (!p.visible) continue;
    const r = (h.alert === "Red" ? 10 : h.alert === "Orange" ? 8.5 : h.current ? 6.6 : 5.4) * scale;
    h._vis = true; h._x = p.x; h._y = p.y; h._r = r;
    ctx.globalAlpha = h.current || hzSel?.key === h.key ? 1 : h.alert === "Green" ? .45 : .7;
    hzGlyph(ctx, h, p.x, p.y, r, now);
  }
  ctx.globalAlpha = 1;
  if (hzSel?._vis) {
    const { _x: x, _y: y, _r: r } = hzSel, pulse = (now / 1600) % 1;
    ctx.strokeStyle = "#f0cf83"; ctx.lineWidth = 2.2; ctx.beginPath(); ctx.arc(x, y, r + 5, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 1 - pulse; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(x, y, r + 6 + pulse * 26, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1;
  }
}
function pickHazard(x, y) {
  if (!layers.hz) return null;
  let best = null, bd = Infinity;
  for (const h of hazards) {
    if (!h._vis) continue;
    const d = Math.hypot(h._x - x, h._y - y);
    if (d <= Math.max(h._r + 4, 10) && d - HZ_RANK[h.alert] * 2 < bd) { bd = d - HZ_RANK[h.alert] * 2; best = h; }
  }
  return best;
}
function pickAny(x, y) {
  const q = pickAt(x, y), h = pickHazard(x, y), a = pickLife(x, y), t = pickTsu(x, y);
  const hits = [q && [Math.hypot(q._x - x, q._y - y), { q }], h && [Math.hypot(h._x - x, h._y - y), { h }], a && [Math.hypot(a._x - x, a._y - y) + 2, { a }], t && [Math.hypot(t._x - x, t._y - y) + 3, { t }]].filter(Boolean);
  return hits.sort((m, n) => m[0] - n[0])[0]?.[1] || {};
}
function hzTip(h) {
  const [sv] = hzSevShort(h);
  return `<b style="color:${HZ_ALERT[h.alert]}">${esc(h.alert)}</b> ${esc(h.name)}<small>${esc(HZ[h.t]?.name || h.t)} · ${esc(hzWhere(h))} · ${esc(sv)} · ${h.current ? "ongoing" : "ended " + ageText(Date.now() - h.to) + " ago"}</small>`;
}
function spanZoom(spanDeg) { return clamp(3.15 * .31 * spanDeg * rad / .62, ZOOM_MIN + .03, 1.4); }
function selectHazard(h, { fly = true } = {}) {
  if (!h) return;
  if (h.t === "EQ") { const q = quakeForGdacs(h); if (q) return select(q, { fly }); }
  clearWave(); selected = null; shake = null; aft = null; pendingFit = null; hzSel = h; hzUserCam = false; llSel = null; tsu = null; tsuPlay = null; setEventUrl(null);
  if (fly) flyTo(h.lon, h.lat, spanZoom({ TC: 34, DR: 26, FL: 14, VO: 9, WF: 10, EQ: 28 }[h.t] || 10));
  const near = nearestCities(h.lon, h.lat), [sv, sl] = hzSevShort(h), col = HZ_ALERT[h.alert];
  const quakes = events.filter((e) => (e.properties.mag || 0) >= 4.5 && arcDegrees(h.lon, h.lat, ...e.geometry.coordinates.slice(0, 2)) * KM_DEG < 300);
  const strongest = quakes.reduce((a, b) => !a || (b.properties.mag || 0) > (a.properties.mag || 0) ? b : a, null);
  const dates = h.to - h.from > 36e5 ? `${fmtShort(h.from)} → ${fmtShort(h.to)}` : fmtTime(h.from);
  $("detail").hidden = false;
  $("detail").innerHTML = `<button class="detail-close" id="detail-close" aria-label="Close and return to globe">×</button>
    <div class="auto-close" id="auto-close"${autoCloseAt ? "" : " hidden"}><i></i><span>Back to globe in <b>${Math.max(1, Math.ceil((autoCloseAt - Date.now()) / 1000))}s</b></span><button id="auto-keep">Keep open</button></div>
    <p class="hz-eyebrow" style="--hc:${HZ[h.t]?.c};--ac:${col}">${hzIcon(h.t)} GDACS · ${esc(HZ[h.t]?.name || h.t)} · <b>${esc(h.alert)} alert</b></p>
    <h3>${esc(h.name)}</h3><p>${esc(hzWhere(h))} · ${esc(dates)} · source ${esc(h.source || "GDACS")}</p>
    <div class="detail-grid">
      <div><b style="color:${col}">${esc(h.alert)}</b><span>GDACS alert level</span></div>
      <div><b>${esc(sv)}</b><span>${esc(sl)}</span></div>
      <div><b>${h.current ? "Ongoing" : "Ended"}</b><span>${hzDays(h)} day${hzDays(h) > 1 ? "s" : ""}${h.current ? "" : " · " + ageText(Date.now() - h.to) + " ago"}</span></div>
      <div id="hz-pop"><b>…</b><span>People exposed</span></div>
    </div>
    <div class="flag gdacs" style="--hc:${col}"><b>${esc(h.alert)} alert: ${esc(HZ_MEAN[h.alert])}</b><span>Automated rating by the UN/EC Global Disaster Alert and Coordination System (GDACS) from hazard strength, exposed population and vulnerability.</span></div>
    <div id="eyes" class="eyes"></div>
    ${h.t === "TC" ? `<h4>Track &amp; wind field</h4><p class="tect" id="hz-track">Loading track, uncertainty cone and wind buffers…</p>` : ""}
    <h4>Nearest cities</h4>
    <ul class="near">${near.map((c) => `<li><b>${c.km < 10 ? "<10" : c.km.toFixed(0)} km ${c.dir}</b> of ${esc(c.name)}, ${esc(c.country)}<span>pop. ${fmtPop(c.pop)}</span></li>`).join("")}</ul>
    <h4>Compound risk</h4>
    <p class="tect">${quakes.length ? `<b>${quakes.length}</b> M4.5+ quake${quakes.length > 1 ? "s" : ""} within 300 km in this window · strongest <button class="hz-link" data-q="${esc(strongest.id)}">M${(strongest.properties.mag || 0).toFixed(1)} ${esc(regionOf(strongest.properties.place))}</button>` : "No M4.5+ quakes within 300 km in the loaded window."}</p>
    ${h.countries.length > 1 ? `<p class="muted">Affected: ${esc(h.countries.join(", "))}</p>` : ""}
    <p class="muted">${h.lat.toFixed(3)}°, ${h.lon.toFixed(3)}° · GDACS ${esc(h.t)} ${esc(h.id)}/${esc(h.ep)}</p>
    ${h.url.report ? `<a href="${esc(h.url.report)}" target="_blank" rel="noopener">GDACS report ↗</a>` : ""}`;
  $("detail-close").addEventListener("click", resetView);
  $("auto-keep").addEventListener("click", cancelAutoClose);
  $("detail").querySelector("[data-q]")?.addEventListener("click", (ev) => select(events.find((e) => e.id === ev.currentTarget.dataset.q)));
  if (fly) armAutoClose();
  eyesFor({ key: "hz:" + h.key, title: h.name, lon: h.lon, lat: h.lat, t0: h.from, t1: h.current ? Date.now() : h.to, half: { TC: 5, DR: 4, FL: 1.5, VO: .8, WF: 1.2, EQ: 1.5 }[h.t] || 1.5, camKm: { TC: 400, DR: 250, VO: 60 }[h.t] || 120, z: { TC: 6, VO: 12 }[h.t] || 9, near: near[0], latest: h.t === "TC", what: (HZ[h.t]?.name || "hazard").toLowerCase() });
  loadImpact(h).then((v) => {
    const el = hzSel?.key === h.key && $("hz-pop"); if (!el) return;
    if (h.t === "TC") el.innerHTML = v.hu ? `<b>${fmtPop(v.hu)}</b><span>In hurricane-force winds${v.ts ? ` · ${fmtPop(v.ts)} in storm winds` : ""}</span>` : `<b>${v.ts ? fmtPop(v.ts) : "—"}</b><span>In tropical-storm winds</span>`;
    else el.innerHTML = `<b>${v.pop ? fmtPop(v.pop) : "—"}</b><span>${v.pop ? "People in impact zone" : "No population estimate"}</span>`;
  }).catch(() => { const el = hzSel?.key === h.key && $("hz-pop"); if (el) el.innerHTML = `<b>—</b><span>Impact data unavailable</span>`; });
  if (h.t === "TC") loadTrack(h).then((tr) => {
    const el = hzSel?.key === h.key && $("hz-track"); if (!el) return;
    if (!tr?.all?.length) { el.textContent = "No track geometry published for this storm."; return; }
    const cats = [...new Set(tr.lines.map((l) => l.cat))].filter((c) => HZ_TRACK_C[c]);
    el.innerHTML = `${cats.map((c) => `<span class="hz-cat" style="--c:${HZ_TRACK_C[c]}">${{ HU: "Hurricane / typhoon", TS: "Tropical storm", TD: "Depression" }[c]}</span>`).join("")}${tr.cone.length ? `<span class="hz-cat cone">Uncertainty cone</span>` : ""}${tr.winds.length ? `<span class="hz-cat wind">Wind buffers (alert colour)</span>` : ""}`;
    if (fly && !hzUserCam) {
      const span = Math.max(...tr.all.map(([lo, la]) => arcDegrees(h.lon, h.lat, lo, la))) * 2 + 8;
      const mid = tr.all[Math.floor(tr.all.length / 2)];
      flyTo((h.lon + mid[0]) / 2, (h.lat + mid[1]) / 2, spanZoom(clamp(span, 12, 90)));
    }
    requestFrame();
  });
  if (tab === "hazards") renderHazards();
  applyFilters();
}
function renderHazards() {
  const view = $("hazard-view");
  const inScope = hazards.filter(hzInScope);
  const counts = Object.fromEntries(Object.keys(HZ).map((t) => [t, inScope.filter((h) => h.t === t).length]));
  // ongoing beats severity: a past red cyclone must never outrank what is happening now
  const tier = (h) => (h.current ? 2 : 0) + (HZ_RANK[h.alert] > 1 ? 1 : 0);
  const rows = inScope.filter((h) => hzFilter === "all" || h.t === hzFilter)
    .sort((a, b) => tier(b) - tier(a) || HZ_RANK[b.alert] - HZ_RANK[a.alert] || b.to - a.to);
  const live = hazards.filter((h) => h.current && h.t !== "EQ"), red = live.filter((h) => h.alert !== "Green").length;
  view.innerHTML = `<div class="hz-head">
      <p class="hz-sum"><b>${live.length}</b> active hazards${red ? ` · <b class="hot">${red}</b> orange/red` : ""}<span>GDACS (UN/EC) · ${hzBusy ? "updating…" : hzLoaded ? "updated " + agoText(Date.now() - hzLoaded) : "loading…"} · refresh 20 min</span></p>
      <div class="hz-filters">${[["all", "All", inScope.length], ...Object.keys(HZ).map((t) => [t, HZ[t].plural, counts[t]])].map(([k, l, n]) => `<button class="${hzFilter === k ? "active" : ""}" data-hzf="${k}" ${n || k === "all" ? "" : "disabled"}>${k === "all" ? "" : hzIcon(k)}${l} <i>${n}</i></button>`).join("")}</div>
      ${hzError ? `<p class="hz-err">${esc(hzError)}</p>` : ""}
    </div>` + (rows.map((h) => {
    const [sv] = hzSevShort(h);
    return `<button class="event-row hz-row ${hzSel?.key === h.key ? "selected" : ""} ${h.current ? "" : "past"}" data-hz="${esc(h.key)}">
      <span class="event-mag hz-badge" style="--row-color:${HZ_ALERT[h.alert]};--hc:${HZ[h.t]?.c}">${hzIcon(h.t)}</span>
      <span><span class="event-place">${esc(h.name)}</span><span class="event-meta"><b style="color:${HZ_ALERT[h.alert]}">${esc(h.alert)}</b> · ${esc(hzWhere(h))} · ${esc(sv)}${h.current ? " · ongoing" : ` · ended ${esc(fmtDay(h.to))}`}</span></span>
      <span class="event-age">${ageText(Date.now() - (h.current ? h.from : h.to))}</span></button>`;
  }).join("") || `<p class="event-empty">${hzBusy || !hzLoaded ? "Loading GDACS hazards…" : scope === "today" ? "No hazards of this type active in the last 24 hours." : "No hazards of this type in the window."}</p>`);
}
function hzLegend() {
  $("hz-legend").innerHTML = ["TC", "VO", "FL", "DR", "WF"].map((t) => `<span style="--hc:${HZ[t].c}">${hzIcon(t)}${HZ[t].name}</span>`).join("")
    + Object.entries(HZ_ALERT).map(([k, c]) => `<span><i style="--c:${c}"></i>${k}</span>`).join("");
}
$("hazard-view").addEventListener("click", (e) => {
  const f = e.target.closest("[data-hzf]"); if (f) { hzFilter = f.dataset.hzf; renderHazards(); return; }
  const b = e.target.closest("[data-hz]"); if (b) selectHazard(hazards.find((h) => h.key === b.dataset.hz));
});

// ---------- live data engine ----------
// EMSC WebSocket push (one shared connection per browser via Web Locks + BroadcastChannel),
// USGS past-hour check every minute (HTTP-cached, so extra tabs are free), full USGS feed sync every 15 min.
const PRELIM_MS = 3 * 3600e3;
let loadedKey = "", lastStatusPost = 0, lastStatusHeard = 0, rebuildTimer = 0, ws = null;
const isQuake = (e) => e.geometry?.type === "Point" && e.properties?.type === "earthquake";
const titleCase = (s) => String(s || "Unspecified region").toLowerCase().replace(/(^|[\s,(\/-])([a-z])/g, (m, a, b) => a + b.toUpperCase())
  .replace(/ (Of|The|And|In|Near)(?= )/g, (m) => m.toLowerCase()).replace(/^near /, "Near ");
const minForFeed = () => FEED_MIN[feedKey] ?? -9;
const feedAccepts = (e) => feedKey === "significant_month" ? (e.properties.sig ?? 0) >= 600 : (e.properties.mag ?? -9) >= minForFeed();
const agoText = (ms) => { const a = ageText(ms); return a === "now" ? "just now" : a + " ago"; };
function sameQuake(a, b) {
  const [alon, alat] = a.geometry.coordinates, [blon, blat] = b.geometry.coordinates;
  return Math.abs(a.properties.time - b.properties.time) < 100e3 && arcDegrees(alon, alat, blon, blat) < 1.5
    && Math.abs((a.properties.mag ?? 0) - (b.properties.mag ?? 0)) < 1.3;
}
function fromEmsc(f) {
  const p = f?.properties || {}, unid = p.unid || f?.id;
  if (!unid || (p.evtype && !/^[ks]e$/.test(p.evtype))) return null; // known/suspected earthquakes only
  const lon = +p.lon, lat = +p.lat, time = Date.parse(p.time);
  if (!isFinite(lon) || !isFinite(lat) || !isFinite(time)) return null;
  return { id: "emsc:" + unid, _prelim: true, type: "Feature", geometry: { type: "Point", coordinates: [lon, lat, Math.abs(+p.depth || 0)] },
    properties: { mag: p.mag == null ? null : +p.mag, magType: p.magtype || "", place: titleCase(p.flynn_region), time, updated: Date.parse(p.lastupdate) || time,
      status: "preliminary", net: p.auth || "EMSC", type: "earthquake", tsunami: 0, url: `https://www.seismicportal.eu/eventdetails.html?unid=${encodeURIComponent(unid)}` } };
}

function rebuild() {
  const now = Date.now(), recent = usgs.filter((u) => u.properties.time > now - PRELIM_MS - 864e5), prelim = [];
  for (const [id, e] of emsc) {
    if (e.properties.time < now - PRELIM_MS) { emsc.delete(id); continue; }
    if (feedKey === "significant_month" || !feedAccepts(e)) continue;
    const match = recent.find((u) => sameQuake(u, e));
    if (match) { if (arrivals.has(id)) { arrivals.set(match.id, arrivals.get(id)); arrivals.delete(id); } continue; }
    prelim.push(e);
  }
  events = usgs.concat(prelim);
  if (deepEvent && !usgs.some((x) => x.id === deepEvent.id)) events.push(deepEvent);
  if (selected && !selected._sim) {
    const next = events.find((x) => x.id === selected.id) || (selected._prelim ? usgs.find((u) => sameQuake(u, selected)) : null);
    if (!next) { selected = null; shake = null; aft = null; clearWave(); $("detail").hidden = true; }
    else if (next !== selected) {
      if (next.id !== selected.id || next.properties.updated !== selected.properties.updated) select(next, { fly: false });
      else selected = next;
    }
  }
  if (lastLoaded) $("freshness").textContent = `Live · ${events.length} events${prelim.length ? ` · ${prelim.length} preliminary` : ""}`;
  applyFilters(!playing);
}
function scheduleRebuild() { if (!rebuildTimer) rebuildTimer = setTimeout(() => { rebuildTimer = 0; rebuild(); }, 200); }

function noteArrival(e, announce) {
  if (seen.has(e.id)) return;
  seen.add(e.id);
  if (!announce || e.properties.time < Date.now() - 2 * 3600e3 || !feedAccepts(e)) return;
  if (!e._prelim && [...emsc.values()].some((p) => sameQuake(p, e))) return; // USGS confirming a quake we already showed
  arrivals.set(e.id, Date.now());
  if ((e.properties.mag ?? 0) >= Math.max(2.5, minForFeed())) toast(e);
  chime(e);
  requestFrame();
}
function toast(e) {
  const box = $("live-toasts"), m = e.properties.mag ?? 0, el = document.createElement("button");
  el.className = "live-toast" + (m >= 5 ? " big" : "");
  el.innerHTML = `<b style="--row-color:${magColor(m)}">M${m.toFixed(1)}</b><span><span class="lt-tag">${e._prelim ? "New · EMSC preliminary" : "New · USGS"}</span>
    <span class="lt-place">${esc(e.properties.place)}</span><small>${agoText(Date.now() - e.properties.time)} · ${e.geometry.coordinates[2].toFixed(0)} km deep · click to fly</small></span>`;
  el.addEventListener("click", () => {
    const cur = events.find((x) => x.id === e.id) || usgs.find((u) => sameQuake(u, e));
    if (cur) { if (playing) togglePlay(); cursor = null; select(cur); }
    el.remove();
  });
  box.prepend(el);
  while (box.children.length > 3) box.lastChild.remove();
  setTimeout(() => el.classList.add("out"), 12e3); setTimeout(() => el.remove(), 12.6e3);
}
function chime(e) {
  if (!soundOn || (e.properties.mag ?? 0) < 5 || (document.hidden && !isLeader)) return;
  try {
    audioCtx ||= new AudioContext();
    const t = audioCtx.currentTime;
    for (const [f, d] of [[523.25, 0], [783.99, .16]]) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0, t + d); g.gain.linearRampToValueAtTime(.12, t + d + .02); g.gain.exponentialRampToValueAtTime(.0001, t + d + 1.1);
      o.connect(g).connect(audioCtx.destination); o.start(t + d); o.stop(t + d + 1.2);
    }
  } catch { /* audio unavailable */ }
}

// EMSC push
function ingestEmsc(action, f, announce = true) {
  const e = fromEmsc(f);
  if (!e) return;
  if (action === "delete") { emsc.delete(e.id); return; }
  const old = emsc.get(e.id);
  if (old && old.properties.updated > e.properties.updated) return;
  emsc.set(e.id, e);
  if (usgs.some((u) => sameQuake(u, e))) seen.add(e.id); else noteArrival(e, announce);
}
function handlePush(msg) { if (msg?.data) { ingestEmsc(msg.action, msg.data); scheduleRebuild(); } }
function connectPush() {
  pushState = ws ? pushState : "connecting"; showPush();
  try { ws = new WebSocket(EMSC_WS); } catch { ws = null; return retryPush(); }
  ws.onopen = () => { wsFails = 0; pushState = "live"; postStatus(); showPush(); };
  ws.onmessage = (m) => {
    let msg; try { msg = JSON.parse(m.data); } catch { return; }
    lastPush = Date.now(); handlePush(msg); bus?.postMessage({ kind: "push", msg, at: lastPush });
  };
  ws.onclose = () => { ws = null; pushState = "reconnecting"; postStatus(); showPush(); retryPush(); };
  ws.onerror = () => ws?.close();
}
function retryPush() { setTimeout(connectPush, Math.min(60e3, 2000 * 2 ** wsFails++) * (.75 + Math.random() * .5)); }
function postStatus() { lastStatusPost = Date.now(); bus?.postMessage({ kind: "status", state: pushState, lastPush }); }
function startPush() {
  if (bus) bus.onmessage = ({ data }) => {
    if (!data) return;
    if (isLeader) { if (data.kind === "hello") postStatus(); return; }
    lastStatusHeard = Date.now();
    if (data.kind === "push") { lastPush = data.at; pushState = "live"; handlePush(data.msg); }
    if (data.kind === "status") { pushState = data.state; lastPush = data.lastPush || lastPush; }
    showPush();
  };
  if (bus && navigator.locks) {
    pushState = "shared"; showPush(); bus.postMessage({ kind: "hello" });
    navigator.locks.request("quakeciv-live-push", () => { isLeader = true; connectPush(); return new Promise(() => {}); });
  } else { isLeader = true; connectPush(); }
}
function showPush() {
  if (!isLeader && pushState !== "shared" && Date.now() - lastStatusHeard > 45e3) pushState = "shared";
  const live = pushState === "live";
  $("push-state").className = "push-state " + (live ? "live" : pushState === "shared" ? "" : "wait");
  $("push-text").textContent = live ? `Push live${isLeader ? "" : " · shared"}` : pushState === "reconnecting" ? "Push reconnecting" : pushState === "connecting" ? "Push connecting" : "Push via other tab";
  $("push-state").title = `EMSC real-time push (one connection shared by all QuakeCiv tabs)${lastPush ? ` · last quake pushed ${agoText(Date.now() - lastPush)}` : " · no quakes pushed yet this session"}`;
}
async function backfillEmsc(force) {
  const start = new Date(Date.now() - PRELIM_MS).toISOString().slice(0, 19);
  const r = await fetch(`${EMSC_FDSN}?format=json&limit=500&orderby=time&starttime=${start}`, { cache: force ? "no-cache" : "default" });
  if (r.status === 204) return;
  if (!r.ok) throw new Error(`EMSC HTTP ${r.status}`);
  for (const f of (await r.json()).features || []) ingestEmsc("create", f, false);
  scheduleRebuild();
}

// USGS
function mergeUsgs(list, announce) {
  const byId = new Map(usgs.map((e) => [e.id, e]));
  let changed = false;
  for (const e of list) {
    if (!feedAccepts(e)) continue;
    const old = byId.get(e.id);
    if (old && old.properties.updated >= e.properties.updated) continue;
    if (!old) noteArrival(e, announce);
    byId.set(e.id, e); changed = true;
  }
  if (changed) { usgs = [...byId.values()]; scheduleRebuild(); }
}
async function quickCheck() {
  if (quickBusy || refreshing || !lastLoaded) return;
  quickBusy = true;
  try {
    const r = await fetch(HOUR_FEED, { cache: "default" }); // ~5 KB; USGS max-age=60 lets other tabs reuse it
    if (!r.ok) throw new Error(`USGS hour HTTP ${r.status}`);
    mergeUsgs(((await r.json()).features || []).filter(isQuake), true);
    quickFails = 0; lastChecked = Date.now(); updateFreshness();
    $("feed-state").className = "feed-state live"; $("error-banner").hidden = true;
  } catch (err) {
    quickFails++; console.warn("USGS quick check:", err);
    if (quickFails > 1) { $("feed-state").className = "feed-state error"; }
  } finally {
    quickBusy = false; nextQuickAt = Date.now() + Math.min(MAX_BACKOFF, QUICK_MS * 2 ** quickFails);
  }
}
async function fullSync(force = false) {
  if (refreshing) return;
  refreshing = true;
  const key = feedKey;
  $("update-now").disabled = true; $("update-now").textContent = "⟳ Updating…";
  $("feed-state").className = "feed-state"; $("freshness").textContent = "Contacting USGS…";
  backfillEmsc(force).catch((err) => console.warn("EMSC backfill:", err));
  try {
    const r = await fetch(FEED_BASE + key + ".geojson", { cache: force ? "no-cache" : "default" });
    if (!r.ok) throw new Error(`USGS HTTP ${r.status}`);
    const data = await r.json();
    if (key !== feedKey) return;
    const list = (data.features || []).filter(isQuake), announce = loadedKey === key;
    for (const e of list) noteArrival(e, announce);
    usgs = list; loadedKey = key; lastLoaded = lastChecked = Date.now(); fullFails = 0;
    if (firstLoad && list.length) {
      const latest = list.reduce((a, b) => b.properties.time > a.properties.time ? b : a);
      [centerLon, centerLat] = latest.geometry.coordinates; firstLoad = false;
    }
    $("feed-state").className = "feed-state live";
    $("feed-eyebrow").textContent = `USGS + EMSC live // ${feedInfo()[1]}`;
    $("error-banner").hidden = true; $("loading").hidden = true;
    rebuild(); updateFreshness();
  } catch (err) {
    fullFails++; console.error("USGS feed:", err);
    $("feed-state").className = "feed-state error"; $("freshness").textContent = lastLoaded ? "Stale · retrying" : "Feed unavailable";
    $("error-banner").hidden = false; $("loading").hidden = lastLoaded > 0;
  } finally {
    refreshing = false;
    nextFullAt = Date.now() + (fullFails ? Math.min(MAX_BACKOFF, 30e3 * 2 ** fullFails) : FULL_MS);
    nextQuickAt = Date.now() + QUICK_MS;
    $("update-now").disabled = false; $("update-now").textContent = "⟳ Update now"; tick();
    if (key !== feedKey) fullSync();
  }
}
function tick() {
  const now = Date.now();
  if (isLeader && bus && now - lastStatusPost > 15e3) postStatus();
  showPush();
  if (refreshing) { $("countdown").textContent = "Syncing…"; return; }
  if (!document.hidden) {
    if (nextFullAt && now >= nextFullAt) { fullSync(); return; }
    if (nextQuickAt && now >= nextQuickAt) quickCheck();
  }
  const s = Math.ceil(Math.max(0, nextQuickAt - now) / 1000);
  $("countdown").textContent = document.hidden ? "Paused" : quickBusy ? "Checking…" : `Next check ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  $("countdown").title = `USGS past-hour check every minute (paused while this tab is hidden) · full sync in ${Math.ceil(Math.max(0, nextFullAt - now) / 60000)} min`;
}
function updateFreshness() {
  if (!lastChecked) return;
  const s = Math.floor((Date.now() - lastChecked) / 1000);
  $("refresh-note").textContent = `USGS checked ${s < 60 ? s + "s" : Math.floor(s / 60) + "m"} ago · push + 1 min check · 15 min sync`;
}
const getJSON = async (name) => { const r = await fetch(DATA + name + DV); if (!r.ok) throw new Error(`${name} HTTP ${r.status}`); return r.json(); };
async function loadStatic() {
  const [w110, pl, labelsData, placesData] = await Promise.all([getJSON("world-110.json"), getJSON("plates.json"), getJSON("country-labels.json"), getJSON("places.json")]);
  land110 = prepRings(w110); plateSegs = pl.segments; plateNames = pl.names;
  countryLabels = labelsData.sort((a, b) => a.m - b.m); cities = placesData;
  requestFrame();
}
async function loadLand50() {
  if (land50Loading) return; land50Loading = true;
  try { land50 = prepRings(await getJSON("world-50.json")); requestFrame(); }
  catch (err) { console.error("50m coastlines:", err); }
}

// ---------- wargame: drop a hypothetical quake anywhere and run every impact model on it ----------
const WG_PRESETS = [
  ["Cascadia", -125.1, 45.5, 9.0, 20, "M9 full rupture · Pacific NW"],
  ["San Andreas", -115.71, 33.35, 7.8, 8, "USGS southern California scenario"],
  ["Hayward", -122.17, 37.8, 7.0, 8, "East Bay · San Francisco"],
  ["New Madrid", -89.59, 36.5, 7.7, 10, "1811–12 repeat · central U.S."],
  ["Alaska 1964", -147.6, 61.0, 9.2, 25, "Good Friday megathrust repeat"],
  ["Tokyo", 139.8, 35.6, 7.3, 30, "Capital-region scenario"],
  ["Nankai", 135.6, 33.0, 9.1, 20, "Japan's official worst case"],
  ["Istanbul", 28.6, 40.8, 7.4, 10, "North Anatolian Fault · Marmara"],
  ["Lisbon 1755", -10.5, 36.5, 8.7, 20, "Gorringe Bank · Atlantic tsunami"],
  ["Himalaya", 85.3, 27.9, 8.4, 15, "Kathmandu · Gangetic Plain"],
];
const HIROSHIMA_J = 6.3e13;
let wgOn = false, wgM = 7.5, wgDepth = 15, wgHover = null, wgN = 0;
const wgEnergy = (M) => 10 ** (1.5 * M + 4.8) / HIROSHIMA_J;
const fmtX = (x) => x >= 1e6 ? (x / 1e6).toFixed(1) + "M" : x >= 1e4 ? Math.round(x / 1e3) + "k" : x >= 10 ? Math.round(x).toLocaleString() : x.toFixed(1);
function unproject(x, y) {
  const R = radiusPx(), X = (x - stage.clientWidth * .5) / R, Y = (stage.clientHeight * .48 - y) / R, d2 = 1 - X * X - Y * Y;
  if (d2 <= 0) return null;
  const sLo = Math.sin(centerLon * rad), cLo = Math.cos(centerLon * rad), sLa = Math.sin(centerLat * rad), cLa = Math.cos(centerLat * rad);
  const D = Math.sqrt(d2), p1 = Y * cLa + D * sLa, z = -Y * sLa + D * cLa;
  return [((Math.atan2(X * cLo + z * sLo, -X * sLo + z * cLo) / rad + 540) % 360) - 180, Math.asin(clamp(p1, -1, 1)) / rad];
}
function wgEvent(lon, lat, M, depth, name) {
  const near = nearestCities(lon, lat, 1)[0], now = Date.now();
  const where = near ? `${near.km < 15 ? "Beneath" : Math.round(near.km) + " km " + near.dir + " of"} ${near.name}, ${near.country}` : `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
  return { id: "sim:" + (++wgN), _sim: true, _simName: name || "", type: "Feature", geometry: { type: "Point", coordinates: [lon, lat, depth] },
    properties: { mag: M, place: name ? `${name} · ${where}` : `Scenario · ${where}`, time: now, updated: now, status: "hypothetical", net: "scenario", magType: "Mw", tsunami: 0, url: "" } };
}
function dropScenario(lon, lat, M = wgM, depth = wgDepth, name = "") {
  cancelAutoClose();
  select(wgEvent(lon, lat, M, depth, name));
}
function wgSync() {
  $("wg-m").value = wgM; $("wg-d").value = wgDepth;
  $("wg-m-v").textContent = "M" + wgM.toFixed(1); $("wg-d-v").textContent = wgDepth + " km";
  const L = 10 ** (-2.44 + .59 * wgM), r6 = radiusFor(wgM, wgDepth, 6);
  $("wg-energy").innerHTML = `<span><b>${fmtX(wgEnergy(wgM))}×</b> Hiroshima</span><span><b>~${L < 10 ? L.toFixed(1) : Math.round(L)} km</b> rupture</span><span><b>${r6 ? Math.round(r6) + " km" : "none"}</b> strong shaking</span>`;
}
function setWargame(on) {
  wgOn = on; wgHover = null;
  $("wg-console").hidden = !on; $("wg-toggle").classList.toggle("on", on); $("wg-toggle").setAttribute("aria-pressed", on);
  stage.classList.toggle("wargaming", on); hoverTip.hidden = true;
  if (on) wgSync(); else if (selected?._sim) resetView();
}
async function wgBrief(e) {
  const el = $("wargame"); if (!el) return;
  const [lon, lat, depth] = e.geometry.coordinates, M = e.properties.mag;
  const L = 10 ** (-2.44 + .59 * M), r6 = radiusFor(M, depth, 6), r8 = radiusFor(M, depth, 8);
  let p6 = 0, p8 = 0, n6 = 0, n8 = 0;
  for (const [, , pop, , clon, clat] of cities) {
    const v = ipe(M, arcDegrees(lon, lat, clon, clat) * 111.195, depth);
    if (v >= 6) { p6 += pop; n6++; } if (v >= 8) { p8 += pop; n8++; }
  }
  el.innerHTML = `<div class="wg-flag"><b>Hypothetical scenario</b><span>Every panel below is a model run for an earthquake that has not happened. Not a forecast or prediction.</span></div>
    <div class="wg-tiles">
      <div><b>${fmtX(wgEnergy(M))}×</b><span>Hiroshima bomb energy</span></div>
      <div><b>${L < 10 ? L.toFixed(1) : Math.round(L)} km</b><span>Typical rupture length</span></div>
      <div><b>${r6 ? Math.round(r6) + " km" : "—"}</b><span>Strong shaking (VI+) radius${r8 ? ` · severe (VIII+) ${Math.round(r8)} km` : ""}</span></div>
      <div><b>${fmtPop(p6)}</b><span>People in ${n6} major cities at VI+${p8 ? ` · ${fmtPop(p8)} at VIII+` : ""}</span></div>
    </div>
    <div class="wg-actions"><button data-wg="share">⧉ Copy scenario link</button><button data-wg="again">↻ Re-run</button></div>
    <div id="wg-hist"><p class="muted">Checking the historical record here…</p></div>`;
  el.querySelector('[data-wg="share"]').addEventListener("click", async (ev) => {
    try { await navigator.clipboard.writeText(location.href); ev.currentTarget.textContent = "✓ Link copied"; } catch { prompt("Scenario link", location.href); }
  });
  el.querySelector('[data-wg="again"]').addEventListener("click", () => dropScenario(lon, lat, M, depth, e._simName));
  const km = clamp(L * 1.5, 150, 600);
  try {
    const r = await fetch(`https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=1900-01-01&latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&maxradiuskm=${km.toFixed(0)}&minmagnitude=6&orderby=magnitude&limit=5`);
    if (!r.ok) throw new Error(r.status);
    const fs = (await r.json()).features;
    if (selected?.id !== e.id) return;
    const top = fs[0]?.properties.mag || 0;
    const verdict = !fs.length ? `No M6+ in the USGS instrumental catalog (1900 onward) within ${km.toFixed(0)} km. Older, pre-seismometer quakes may still have struck here.`
      : top >= M - .05 ? `This region has already produced an M${top.toFixed(1)}. Your scenario is within its recorded range.`
      : `The largest recorded here is M${top.toFixed(1)}. Your scenario releases ${fmtX(10 ** (1.5 * (M - top)))}× more energy.`;
    $("wg-hist").innerHTML = `<h4>Has it happened here?</h4><p class="wg-verdict">${verdict}</p>`
      + fs.map((f, i) => `<button class="wg-real" data-wh="${i}"><i style="--row-color:${magColor(f.properties.mag)}">M${f.properties.mag.toFixed(1)}</i><span>${esc(f.properties.place || "")}</span><small>${new Date(f.properties.time).getUTCFullYear()}</small></button>`).join("");
    $("wg-hist").querySelectorAll("[data-wh]").forEach((b) => b.addEventListener("click", () => {
      const f = fs[+b.dataset.wh];
      f.properties.detail ||= `https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=${encodeURIComponent(f.id)}&format=geojson`;
      deepEvent = f; if (!events.some((x) => x.id === f.id)) events.push(f);
      select(f);
    }));
  } catch { if (selected?.id === e.id) $("wg-hist").innerHTML = `<p class="muted">USGS historical catalog unavailable right now.</p>`; }
}
function drawWargame(now, scale) {
  if (selected?._sim) {
    const [lon, lat] = selected.geometry.coordinates, m = selected.properties.mag, p = project(lon, lat);
    selected._vis = p.visible;
    if (p.visible) {
      const r = clamp(1.6 + m * 1.45, 2, 15) * scale;
      selected._x = p.x; selected._y = p.y; selected._r = r;
      for (let i = 0; i < 3; i++) {
        const ph = ((now / 1800) + i / 3) % 1;
        qctx.globalAlpha = (1 - ph) * .8; qctx.strokeStyle = i ? "#ff5a4e" : "#ffd9a0"; qctx.lineWidth = 2 - i * .4;
        qctx.beginPath(); qctx.arc(p.x, p.y, r + 4 + ph * (40 + m * 8), 0, Math.PI * 2); qctx.stroke();
      }
      qctx.globalAlpha = 1; qctx.fillStyle = "#ff3b30"; qctx.strokeStyle = "#fff1d6"; qctx.lineWidth = 1.5;
      qctx.beginPath();
      for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? r * .55 : r * 1.25; qctx.lineTo(p.x + Math.cos(a) * rr, p.y + Math.sin(a) * rr); }
      qctx.closePath(); qctx.fill(); qctx.stroke();
    }
  }
  if (!wgOn || !wgHover || drag) return;
  const [lon, lat] = wgHover, p = project(lon, lat);
  if (!p.visible) return;
  qctx.setLineDash([5, 4]);
  for (const [lvl, col] of [[6, "rgba(255,170,80,.9)"], [8, "rgba(255,70,60,.95)"]]) {
    const km = radiusFor(wgM, wgDepth, lvl); if (km < 2) continue;
    qctx.strokeStyle = col; qctx.lineWidth = 1.6; qctx.beginPath();
    let open = false;
    for (let b = 0; b <= 360; b += 5) { const [a, c] = destination(lon, lat, b, km), q = project(a, c); if (!q.visible) { open = false; continue; } open ? qctx.lineTo(q.x, q.y) : qctx.moveTo(q.x, q.y); open = true; }
    qctx.stroke();
  }
  qctx.setLineDash([]);
  qctx.strokeStyle = "#ffd9a0"; qctx.lineWidth = 1.2; qctx.beginPath();
  qctx.moveTo(p.x - 14, p.y); qctx.lineTo(p.x - 4, p.y); qctx.moveTo(p.x + 4, p.y); qctx.lineTo(p.x + 14, p.y);
  qctx.moveTo(p.x, p.y - 14); qctx.lineTo(p.x, p.y - 4); qctx.moveTo(p.x, p.y + 4); qctx.lineTo(p.x, p.y + 14); qctx.stroke();
}
$("wg-toggle").addEventListener("click", () => setWargame(!wgOn));
$("wg-close").addEventListener("click", () => setWargame(false));
$("wg-presets").innerHTML = WG_PRESETS.map(([n, , , M, , sub], i) => `<button data-wp="${i}"><b>${esc(n)}</b><i>M${M.toFixed(1)}</i><small>${esc(sub)}</small></button>`).join("");
$("wg-presets").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-wp]"); if (!b) return;
  const [n, lon, lat, M, d] = WG_PRESETS[+b.dataset.wp];
  wgM = M; wgDepth = d; wgSync(); dropScenario(lon, lat, M, d, n);
});
for (const id of ["wg-m", "wg-d"]) {
  $(id).addEventListener("input", () => { wgM = +$("wg-m").value; wgDepth = +$("wg-d").value; wgSync(); });
  $(id).addEventListener("change", () => { if (selected?._sim) { const [lon, lat] = selected.geometry.coordinates; dropScenario(lon, lat, wgM, wgDepth, selected._simName); } });
}

// ---------- interaction ----------
function localPoint(e) { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
function pickAt(x, y) {
  let best = null, bestScore = Infinity;
  for (const e of shown) {
    if (!e._vis) continue;
    const d = Math.hypot(e._x - x, e._y - y);
    if (d > Math.max(e._r + 4, 9)) continue;
    const score = d - (e.properties.mag || 0) * 2;
    if (score < bestScore) { bestScore = score; best = e; }
  }
  return best;
}
stage.addEventListener("pointerdown", (e) => {
  if (e.target.closest(".stage-ui") || e.button > 0) return;
  stopFlight(); bumpAutoClose(); if (wave) wave.userCam = true; hzUserCam = true;
  drag = { x: e.clientX, y: e.clientY, lon: centerLon, lat: centerLat, moved: false };
  stage.setPointerCapture(e.pointerId); hoverTip.hidden = true;
});
stage.addEventListener("pointermove", (e) => {
  if (drag) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    const k = zoom / ZOOM_HOME;
    centerLon = drag.lon - dx * .32 * k; centerLat = clamp(drag.lat + dy * .28 * k, -80, 80);
    stage.classList.add("dragging"); requestFrame(); return;
  }
  if (e.target.closest(".stage-ui")) { hoverTip.hidden = true; wgHover = null; return; }
  if (wgOn) {
    const [x, y] = localPoint(e); wgHover = unproject(x, y);
    hoverTip.hidden = !wgHover;
    if (wgHover) {
      const r6 = radiusFor(wgM, wgDepth, 6);
      hoverTip.style.left = `${x}px`; hoverTip.style.top = `${y}px`;
      hoverTip.innerHTML = `<b>Drop M${wgM.toFixed(1)}</b> ${wgDepth} km deep<small>${wgHover[1].toFixed(2)}°, ${wgHover[0].toFixed(2)}° · ${r6 ? `strong shaking to ~${Math.round(r6)} km` : "light shaking only"}</small>`;
    }
    return;
  }
  const [x, y] = localPoint(e), { q: hit, h: hz, a: asset, t: tp } = pickAny(x, y);
  stage.classList.toggle("over-quake", !!(hit || hz || asset || tp));
  if (!hit && !hz && !asset && !tp) { hoverTip.hidden = true; return; }
  hoverTip.hidden = false;
  hoverTip.style.left = `${x}px`; hoverTip.style.top = `${y}px`;
  if (hz) { hoverTip.innerHTML = hzTip(hz); return; }
  if (asset) { hoverTip.innerHTML = llTip(asset); return; }
  if (tp) { hoverTip.innerHTML = tsuTip(tp); return; }
  hoverTip.innerHTML = `<b>M${(hit.properties.mag || 0).toFixed(1)}</b> ${esc(hit.properties.place)}<small>${hit.geometry.coordinates[2].toFixed(0)} km deep · ${ageText(Date.now() - hit.properties.time)} ago</small>`;
});
stage.addEventListener("pointerup", (e) => {
  if (!drag) return;
  const wasClick = !drag.moved; drag = null; stage.classList.remove("dragging");
  if (wasClick && wgOn) { const ll = unproject(...localPoint(e)); if (ll) dropScenario(ll[0], ll[1]); return; }
  if (wasClick) { const [x, y] = localPoint(e), { q, h, a, t } = pickAny(x, y); if (q) select(q); else if (h) selectHazard(h); else if (a) selectLife(a); else if (t && !tsu.histSel) { tsuCity = tsuCity === t ? null : t; cancelAutoClose(); renderTsunami(); requestFrame(); } }
});
stage.addEventListener("pointerleave", () => { hoverTip.hidden = true; wgHover = null; });
stage.addEventListener("wheel", (e) => {
  if (e.target.closest(".stage-ui")) return;
  e.preventDefault(); stopFlight(); bumpAutoClose(); if (wave) wave.userCam = true; hzUserCam = true;
  zoom = clamp(zoom * Math.exp(e.deltaY * .0012), ZOOM_MIN, ZOOM_MAX); requestFrame();
}, { passive: false });
// after zooming into an event, return to the globe after 25 s without interaction
const AUTO_CLOSE_MS = 25e3;
let autoCloseAt = 0, autoTimer = 0;
function armAutoClose() { autoCloseAt = Date.now() + AUTO_CLOSE_MS; if (!autoTimer) autoTimer = setInterval(autoTick, 250); autoTick(); }
function bumpAutoClose() { if (autoCloseAt) armAutoClose(); }
function cancelAutoClose() { autoCloseAt = 0; clearInterval(autoTimer); autoTimer = 0; const el = $("auto-close"); if (el) el.hidden = true; }
function autoTick() {
  if (!autoCloseAt || (!selected && !hzSel)) return cancelAutoClose();
  const left = autoCloseAt - Date.now(), el = $("auto-close");
  if (left <= 0) { resetView(); return; }
  if (el) { el.hidden = false; el.querySelector("b").textContent = Math.ceil(left / 1000) + "s"; el.style.setProperty("--p", (left / AUTO_CLOSE_MS).toFixed(3)); }
}
for (const ev of ["pointerdown", "wheel"]) $("detail").addEventListener(ev, (e) => { if (!e.target.closest("#auto-keep, #detail-close")) bumpAutoClose(); }, { passive: true });
function resetView() { cancelAutoClose(); clearTimeout(eyes?.camT); eyes?.ctl.abort(); eyes = null; eyesLbClose(); eyesPopHide(); clearWave(); selected = null; shake = null; aft = null; hzSel = null; llSel = null; tsu = null; tsuPlay = null; tsuCity = null; setEventUrl(null); $("detail").hidden = true; applyFilters(); flyTo(-25, 15, ZOOM_HOME); }
// shareable deep link: ?event=<USGS event id> opens that quake, even one outside the live feed
let deepEvent = null;
function setEventUrl(id, sim = null) {
  const u = new URL(location.href);
  if ((u.searchParams.get("event") || null) === id && (u.searchParams.get("sim") || null) === sim) return;
  id ? u.searchParams.set("event", id) : u.searchParams.delete("event");
  sim ? u.searchParams.set("sim", sim) : u.searchParams.delete("sim");
  history.replaceState(null, "", u);
}
async function openDeepLink(ready) {
  const qs = new URLSearchParams(location.search), sim = qs.get("sim"), id = qs.get("event");
  if (sim) {
    const [lon, lat, M, d, ...name] = sim.split(",");
    if ([lon, lat, M, d].every((v) => isFinite(+v))) {
      await ready;
      wgM = clamp(+M, 5, 9.5); wgDepth = clamp(Math.round(+d), 5, 300); setWargame(true);
      dropScenario(+lon, +lat, wgM, wgDepth, name.join(","));
      return;
    }
  }
  if (!id) return;
  try {
    const url = `https://earthquake.usgs.gov/fdsnws/event/1/query?eventid=${encodeURIComponent(id)}&format=geojson`;
    const r = await fetch(url);
    if (!r.ok) throw new Error("HTTP " + r.status);
    const f = await r.json();
    if (f.type !== "Feature") throw new Error("not a single event");
    f.properties.detail = url; deepEvent = f;
    if (!events.some((x) => x.id === f.id)) events.push(f);
    await ready;
    select(events.find((x) => x.id === f.id) || f);
  } catch (err) { console.warn("Deep link", id, err.message); }
}

new ResizeObserver(resize).observe(stage);
$("reset-view").addEventListener("click", resetView);
$("update-now").addEventListener("click", () => { fullSync(true); loadHazards(true); });
$("event-search").addEventListener("input", (e) => { query = e.target.value.trim().toLowerCase(); applyFilters(); });
for (const [id, value] of [["filter-all", 0], ["filter-4", 4], ["filter-5", 5]]) $(id).addEventListener("click", () => {
  minMag = value; document.querySelectorAll(".panel-tools button").forEach((b) => b.classList.toggle("active", b.id === id)); applyFilters();
});
$("tab-events").addEventListener("click", () => setTab("events"));
$("tab-stats").addEventListener("click", () => setTab("stats"));
$("tab-hazards").addEventListener("click", () => setTab("hazards"));
$("event-list").addEventListener("click", (e) => {
  const g = e.target.closest("[data-go]"); if (g) return setTab(g.dataset.go);
  const b = e.target.closest("[data-id]"); if (b) select(events.find((x) => x.id === b.dataset.id));
});
document.querySelectorAll("#scope-toggle button").forEach((b) => b.addEventListener("click", () => setScope(b.dataset.scope)));
setScope(scope);
$("stats-view").addEventListener("click", (e) => {
  const b = e.target.closest("[data-id]"); if (b) return select(events.find((x) => x.id === b.dataset.id));
  const r = e.target.closest("[data-region]");
  if (r) { $("event-search").value = r.dataset.region; query = r.dataset.region.toLowerCase(); applyFilters(); }
});
const feedSelect = $("feed-select");
feedSelect.innerHTML = FEEDS.map(([k, label]) => `<option value="${k}">${label}</option>`).join("");
feedSelect.value = feedKey;
feedSelect.addEventListener("change", () => {
  feedKey = feedSelect.value; localStorage.setItem("qc.feed", feedKey);
  if (playing) togglePlay();
  cursor = null; $("loading").hidden = false; fullSync();
});
$("time-slider").addEventListener("input", (e) => { if (playing) togglePlay(); setCursorFromSlider(+e.target.value); applyFilters(false); });
$("time-slider").addEventListener("change", () => applyFilters());
$("play").addEventListener("click", togglePlay);
for (const name of ["plates", "countries", "cities", "shake", "aft", "hz", "ll", "ts"]) $(`layer-${name}`).addEventListener("change", (e) => { layers[name] = e.target.checked; requestFrame(); });
$("layer-sound").checked = soundOn;
$("layer-sound").addEventListener("change", (e) => {
  soundOn = e.target.checked; localStorage.setItem("qc.sound", soundOn ? "1" : "0");
  if (soundOn) { try { audioCtx ||= new AudioContext(); audioCtx.resume(); } catch { /* no audio */ } }
});
$("layer-toggle").addEventListener("click", () => {
  const p = $("layer-panel"); p.classList.toggle("collapsed"); $("layer-toggle").setAttribute("aria-expanded", !p.classList.contains("collapsed"));
});
window.addEventListener("keydown", (e) => { if (e.key === "Escape") resetView(); });

mapCtx = canvas.getContext("2d"); qctx = qcanvas.getContext("2d"); sctx = shakeCanvas.getContext("2d");
if (innerWidth < 900) { $("layer-panel").classList.add("collapsed"); $("layer-toggle").setAttribute("aria-expanded", "false"); }
resize();
setHud(hudMode);
const staticReady = loadStatic().catch((err) => console.error("Static geodata:", err));
fullSync(); startPush(); hzLegend(); llLegend(); loadHazards(); loadTsuAlerts(); openDeepLink(staticReady);
setInterval(tick, 1000); setInterval(() => { if (!document.hidden) loadTsuAlerts(); }, 600e3); setInterval(updateFreshness, 5000);
setInterval(() => { if (!document.hidden) loadHazards(); else if (tab === "hazards") renderHazards(); }, 30e3);
document.addEventListener("visibilitychange", () => { if (!document.hidden) tick(); });
requestAnimationFrame(pulseLoop);
