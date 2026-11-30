import { esc } from "../../format.js";

const FEED = "https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=NOW-48HOURS&minlatitude=24&maxlatitude=50&minlongitude=-125&maxlongitude=-66&minmagnitude=1&limit=400&orderby=time";
const MIN_X = -2356.897063031446;
const MAX_Y = 1563.4458512735305;
const MARGIN = 200;
const R_EARTH_KM = 6371.0088;
const LAT1 = 29.5;
const LAT2 = 45.5;
const LON0 = -96;
const n = (Math.sin(LAT1 * Math.PI / 180) + Math.sin(LAT2 * Math.PI / 180)) / 2;
const c = Math.cos(LAT1 * Math.PI / 180) ** 2 + 2 * n * Math.sin(LAT1 * Math.PI / 180);
const rho0 = R_EARTH_KM * Math.sqrt(c - 2 * n * Math.sin(37.5 * Math.PI / 180)) / n;

const project = (lon, lat) => {
  const phi = lat * Math.PI / 180;
  const rho = R_EARTH_KM * Math.sqrt(c - 2 * n * Math.sin(phi)) / n;
  const theta = n * ((lon - LON0) * Math.PI / 180);
  return [rho * Math.sin(theta) - MIN_X + MARGIN, MAX_Y - (rho0 - rho * Math.cos(theta)) + MARGIN];
};
const color = (mag) => mag >= 5 ? "#ef6d5c" : mag >= 3 ? "#e3bd5c" : "#63b982";
const age = (time) => {
  const mins = Math.max(0, Math.floor((Date.now() - time) / 60000));
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
};

function addStyles() {
  const style = document.createElement("style");
  style.textContent = `
    .quake-dock {
      padding: 0;
      border-left-color: rgba(239,207,143,.82);
      box-shadow: -18px 0 60px rgba(0,0,0,.28), 0 0 0 1px rgba(16,13,6,.9);
      background-image: linear-gradient(180deg,rgba(8,15,24,.76),rgba(8,15,24,.94)),url("assets/quake/panel-texture.webp");
      background-size: auto 100%, cover;
      background-position: center;
    }
    .quake-dock-head {
      position: sticky; top: 0; z-index: 2; min-height: 154px; padding: 22px 122px 15px 18px;
      border-bottom: 1px solid var(--line);
      background: linear-gradient(90deg,rgba(17,26,37,.98),rgba(17,26,37,.86) 68%,rgba(17,26,37,.6));
      overflow: hidden;
    }
    .quake-dock-head::after {
      content: "";
      position: absolute; width: 104px; height: 104px; right: 9px; top: 23px;
      border-radius: 50%;
      background: url("assets/quake/quake-medallion.webp") center / cover;
      box-shadow: 0 0 0 1px var(--gold), 0 0 22px rgba(201,164,92,.18), 0 12px 30px rgba(0,0,0,.55);
      mix-blend-mode: screen;
    }
    .quake-dock-head .icon-btn { z-index: 3; }
    .quake-kicker { color: var(--gold); font: 10px var(--sans); letter-spacing: .2em; text-transform: uppercase; }
    .quake-dock h2 { margin: 4px 0 2px; color: var(--gold-bright); font: normal 27px var(--serif); letter-spacing: .055em; text-shadow: 0 2px 4px rgba(0,0,0,.7); }
    .quake-dock p { color: var(--ink-dim); font: 12px/1.45 var(--sans); margin: 5px 0 0; }
    .quake-summary { display: grid; grid-template-columns: repeat(3,1fr); gap: 1px; margin-top: 12px; background: var(--line); border: 1px solid var(--line); border-radius: 5px; overflow: hidden; width: calc(100% + 92px); }
    .quake-summary span { background: rgba(9,14,22,.88); padding: 7px; color: var(--ink-dim); font-size: 10px; }
    .quake-summary b { display: block; color: var(--ink); font: 17px var(--serif); }
    .quake-list { padding: 8px; background: linear-gradient(180deg,rgba(6,11,18,.28),rgba(6,11,18,.72)); }
    .quake-row { width: 100%; display: grid; grid-template-columns: 44px 1fr auto; gap: 9px; align-items: center; text-align: left; border: 1px solid transparent; border-bottom-color: rgba(201,164,92,.24); background: transparent; color: var(--ink); padding: 9px 8px; border-radius: 4px; }
    .quake-row:hover,.quake-row.active {
      border-color: var(--gold);
      background: linear-gradient(90deg,rgba(109,31,47,.48),rgba(90,74,36,.64),rgba(28,41,56,.56));
      box-shadow: inset 3px 0 0 var(--gold);
    }
    .quake-mag { width: 41px; height: 41px; display: grid; place-items: center; border: 1px solid var(--gold); border-radius: 50%; color: var(--gold-bright); background: radial-gradient(circle at 50% 35%,#263c55,#101a26); font: bold 15px var(--serif); }
    .quake-place { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font: 13px var(--serif); color: var(--gold-bright); }
    .quake-meta { display: block; color: var(--ink-dim); font-size: 10px; margin-top: 3px; }
    .quake-age { color: var(--ink-dim); font-size: 10px; white-space: nowrap; }
    .quake-detail {
      position: relative; padding: 17px 16px 16px; border-top: 1px solid var(--line);
      background: linear-gradient(180deg,rgba(41,22,22,.88),rgba(7,12,19,.78));
    }
    .quake-detail::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 2px; background: linear-gradient(90deg,transparent,var(--gold),#c84f48,transparent); }
    .quake-detail h3 { margin: 0 0 4px; color: var(--gold-bright); font: normal 20px var(--serif); }
    .quake-detail-grid { display: grid; grid-template-columns: repeat(2,1fr); gap: 6px; margin: 12px 0; }
    .quake-tile { border: 1px solid rgba(201,164,92,.34); border-radius: 4px; padding: 8px; background: rgba(255,255,255,.025); }
    .quake-tile b { display: block; color: var(--ink); font: 18px var(--serif); }
    .quake-tile span { color: var(--ink-dim); font-size: 9px; letter-spacing: .08em; text-transform: uppercase; }
    .quake-products { display: flex; flex-wrap: wrap; gap: 5px; margin: 8px 0; }
    .quake-products span { border: 1px solid rgba(201,164,92,.3); border-radius: 10px; padding: 3px 7px; color: var(--ink-dim); font-size: 10px; }
    .quake-products .on { border-color: #6fc38a; color: #bce8c8; }
    .quake-link { display: inline-block; margin-top: 8px; padding: 8px 12px; color: var(--gold-bright); border: 1px solid var(--gold); border-radius: 4px; background: linear-gradient(#4b3840,#241f27); box-shadow: 0 3px 12px rgba(0,0,0,.25); font: 12px var(--serif); }
  `;
  document.head.appendChild(style);
}

export function install(app) {
  addStyles();
  let events = [];
  let selected = null;
  let dock = null;
  let button = null;
  let enabled = true;
  let version = 0;

  const byId = () => new Map(events.map((e) => [e.id, e]));
  const productLabels = [["shakemap", "ShakeMap"], ["losspager", "PAGER"], ["dyfi", "DYFI"], ["finite-fault", "Finite fault"], ["oaf", "Aftershock"]];
  const products = (p) => {
    const types = new Set((p.types || "").split(",").filter(Boolean));
    return productLabels.map(([id, label]) => `<span class="${types.has(id) ? "on" : ""}">${label}${types.has(id) ? " ✓" : ""}</span>`).join("");
  };

  const render = () => {
    if (!dock) return;
    const strongest = events.length ? Math.max(...events.map((e) => e.properties.mag || 0)) : 0;
    dock.innerHTML = `
      <div class="quake-dock-head">
        <button type="button" class="icon-btn" data-close aria-label="Close earthquake view" style="position:absolute;right:12px;top:13px">✕</button>
        <div class="quake-kicker">HowardAI seismic intelligence</div>
        <h2>Quake Monitor</h2>
        <p>Free USGS catalog, drawn directly on the United States map.</p>
        <div class="quake-summary">
          <span><b>${events.length}</b>48-hour events</span>
          <span><b>M${strongest.toFixed(1)}</b>strongest</span>
          <span><b>${events.filter((e) => (e.properties.mag || 0) >= 3).length}</b>M3+ events</span>
        </div>
      </div>
      <div class="quake-list">${events.slice(0, 100).map((e) => `
        <button class="quake-row ${selected?.id === e.id ? "active" : ""}" data-quake="${esc(e.id)}">
          <span class="quake-mag" style="border-color:${color(e.properties.mag || 0)}">M${(e.properties.mag || 0).toFixed(1)}</span>
          <span><span class="quake-place">${esc(e.properties.place)}</span><span class="quake-meta">${Number(e.geometry.coordinates[2] || 0).toFixed(1)} km deep · ${esc(e.properties.status || "automatic")}</span></span>
          <span class="quake-age">${age(e.properties.time)}</span>
        </button>`).join("") || `<p style="padding:12px">No recent U.S. events in this catalog window.</p>`}
      </div>
      ${selected ? detailHtml(selected) : ""}
    `;
    dock.querySelector("[data-close]")?.addEventListener("click", close);
    dock.querySelectorAll("[data-quake]").forEach((row) => row.addEventListener("click", () => select(byId().get(row.dataset.quake))));
  };

  const detailHtml = (e) => {
    const p = e.properties;
    const [lon, lat, depth] = e.geometry.coordinates;
    return `<div class="quake-detail">
      <h3>${esc(p.place)}</h3>
      <p>${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(p.time)} · updated ${age(p.updated)}</p>
      <div class="quake-detail-grid">
        <div class="quake-tile"><b>M${(p.mag || 0).toFixed(1)}</b><span>Magnitude</span></div>
        <div class="quake-tile"><b>${Number(depth || 0).toFixed(1)} km</b><span>Depth</span></div>
        <div class="quake-tile"><b>${p.mmi == null ? "—" : Number(p.mmi).toFixed(1)}</b><span>Maximum MMI</span></div>
        <div class="quake-tile"><b>${p.nst ?? "—"}</b><span>Stations</span></div>
      </div>
      <div class="quake-products">${products(p)}</div>
      <p class="mono">${lat.toFixed(4)}, ${lon.toFixed(4)} · ${esc(p.magType || "unknown")} · ${esc(e.id)}</p>
      <a class="quake-link" href="${esc(p.url)}" target="_blank" rel="noreferrer">Official USGS event ↗</a>
    </div>`;
  };

  const open = () => {
    dock = app.ui.dock("right", { width: 390, label: "Quake Monitor" });
    dock.classList.add("quake-dock");
    button?.setAttribute("aria-pressed", "true");
    render();
  };
  const close = () => {
    if (dock) app.ui.undock("right");
    dock = null;
    button?.setAttribute("aria-pressed", "false");
  };
  const select = (event) => {
    if (!event) return;
    selected = event;
    enabled = true;
    const [x, y] = project(...event.geometry.coordinates.slice(0, 2));
    event.x = x;
    event.y = y;
    app.flyTo(x, y, Math.max(app.cam.fitScale, 0.42), 850);
    app.invalidate();
    open();
  };

  const layer = {
    id: "quakes", z: 86,
    visible: () => enabled && events.length > 0,
    sig: () => `${version}:${selected?.id || ""}`,
    draw(ctx, vp, w) {
      const scale = vp.s;
      for (const e of events) {
        const [x, y] = project(e.geometry.coordinates[0], e.geometry.coordinates[1]);
        e.x = x; e.y = y;
        if (x < vp.x0 - 100 || x > vp.x1 + 100 || y < vp.y0 - 100 || y > vp.y1 + 100) continue;
        const mag = e.properties.mag || 0;
        const r = (5 + mag * 1.6) / scale;
        const selectedEvent = e.id === selected?.id;
        if (selectedEvent) {
          ctx.fillStyle = `${color(mag)}25`;
          ctx.strokeStyle = color(mag);
          for (const radius of [r * 2.8, r * 4.8]) {
            ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill();
            ctx.lineWidth = 1.5 / scale; ctx.stroke();
          }
        }
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = color(mag); ctx.fill();
        ctx.strokeStyle = "#fff0cf"; ctx.lineWidth = 2 / scale; ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, Math.max(1.2 / scale, r * .22), 0, Math.PI * 2);
        ctx.fillStyle = "#1b2631"; ctx.fill();
      }
    },
    hit(x, y, Rpx) {
      const tolerance = 12 / Math.max(.1, Rpx / app.w.grid.R);
      let hit = null, best = Infinity;
      for (const e of events) {
        if (e.x == null) continue;
        const d = Math.hypot(x - e.x, y - e.y);
        if (d < tolerance + (e.properties.mag || 0) * 2 && d < best) { hit = e; best = d; }
      }
      return hit;
    },
    tooltip(e) {
      return `<b style="color:var(--gold-bright)">M ${(e.properties.mag || 0).toFixed(1)}</b><br>${esc(e.properties.place)}<br><span class="muted">${age(e.properties.time)} · ${Number(e.geometry.coordinates[2] || 0).toFixed(1)} km deep</span>`;
    },
    click(e) { select(e); return true; },
  };
  app.registerStaticLayer(layer);
  app.ui.addMapToggle({
    id: "quakes", label: "Quakes", icon: "⚡", title: "USGS recent earthquake catalog", default: true,
    get: () => enabled, set: (value) => { enabled = !!value; app.invalidate(); },
  });
  button = app.ui.addTopButton({
    id: "quakes", icon: "⚡", label: "Quakes",
    title: "Open the live USGS earthquake monitor", onClick: () => dock ? close() : open(),
  });

  app.on("escape", () => { if (dock) { close(); return true; } return false; });
  const refresh = async () => {
    try {
      const response = await fetch(FEED, { cache: "no-store" });
      if (!response.ok) throw new Error(`USGS ${response.status}`);
      const data = await response.json();
      events = data.features.filter((e) => e.geometry?.type === "Point" && e.properties?.type === "earthquake");
      selected = selected ? events.find((e) => e.id === selected.id) || events[0] || null : events[0] || null;
      version++;
      render();
      app.invalidate();
      app.ui.toast(`${events.length} USGS earthquakes mapped`);
    } catch (error) {
      console.error("Quake Monitor:", error);
      app.ui.toast("USGS earthquake feed unavailable");
    }
  };
  button.setAttribute("aria-pressed", "false");
  refresh();
  setInterval(refresh, 300000);
  open();
}
