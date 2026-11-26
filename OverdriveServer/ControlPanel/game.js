/* Overdrive 2D web client — game logic
 * Talks to OverdriveServer over WebSocket (port 7118) using the
 * Partydrive message protocol (NetDefinitions.cs):
 *   envelope: {"eventType": "...", "payload": ...}
 *   car_data / available_cars / track_data payloads are STRINGIFIED JSON
 *   (server uses Newtonsoft for those), so they are parsed twice here.
 */

"use strict";

/* ============================== constants ============================== */

const SEG = {
  UNKNOWN: 0, STRAIGHT: 1, TURN: 2, PRE: 3, FINISH: 4, FNF: 5, CRISS: 6,
  RAMP: 7, LAND: 8, OVAL: 9, BOTTLE: 10, CROSS: 11, F1: 12, DBLX: 13,
};
const SEG_NAME = ["Unknown", "Straight", "Turn", "Pre-Finish", "Finish", "FnF",
  "Cross", "Ramp", "Landing", "Oval", "Bottleneck", "Crossroads", "F1", "DoubleCross"];
const MODELS = ["Unknown", "Kourai", "Boson", "Rho", "Katal", "Hadion", "Spektrix",
  "Corax", "Groundshock", "Skull", "Thermo", "Nuke", "Guardian", "IceWave", "Bigbang",
  "Freewheel", "X52", "X52 Ice", "Mammoth", "Dynamo", "Nuke Phantom", "Neon Prime"];
const COLORS = [
  { ui: "#ff5757", rgb: [14, 1, 1] },    // red
  { ui: "#4da3ff", rgb: [1, 6, 14] },    // blue
  { ui: "#ffd84d", rgb: [14, 10, 0] },   // yellow
  { ui: "#54e08a", rgb: [0, 12, 4] },    // green
  { ui: "#c96bff", rgb: [10, 0, 14] },   // purple
  { ui: "#4dfff0", rgb: [0, 11, 12] },   // cyan
];
const HOP_LANES = [67.5, 22.5, -22.5, -67.5];   // the four raceable lanes (mm)
const UNIT_MM = 200;                           // ~mm per grid unit (dead reckoning)

/* ============================== state ============================== */

const S = {
  ws: null, wsOn: false,
  view: "garage",              // garage | setup | race | results
  track: null,                 // SegmentData[] (parsed)
  path: null,                  // geometry built from track
  scanActive: false, scanSegs: 0, finishLines: 1,
  cars: new Map(),             // id -> car record
  avail: [],
  laps: 3, battle: false,
  lineupLeft: 0,
  race: null,                  // active race state
  fireCd: 0,
  logs: [],
  nextColor: 0,
};

function newCar(id) {
  const colorIdx = S.nextColor % COLORS.length;
  S.nextColor++;
  return {
    id, colorIdx, colored: false,
    name: "Car", model: 0,
    speedMMPS: 0, offsetMM: 0, charging: false, onTrack: false,
    batteryStatus: 0, batteryMillivolts: 0, hasPFeatures: false,
    trackIndex: null, trust: 0, frac: 0,
    role: "ai",
  };
}

/* ============================== websocket ============================== */

function wsConnect() {
  const host = location.hostname || "localhost";
  try {
    S.ws = new WebSocket(`ws://${host}:7118`);
  } catch (e) { return; }
  S.ws.onopen = () => {
    S.wsOn = true; renderHeader();
    send("request_cars", null);
    send("get_available_cars", null);
    send("get_track", null);
    logLine("connected to server");
  };
  S.ws.onclose = () => {
    S.wsOn = false; renderHeader();
    setTimeout(wsConnect, 2000);
  };
  S.ws.onerror = () => { try { S.ws.close(); } catch (e) { /* noop */ } };
  S.ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    handleMessage(msg);
  };
}

function send(eventType, payload) {
  if (S.ws && S.wsOn) S.ws.send(JSON.stringify({ eventType, payload }));
}

/* Newtonsoft-stringified payloads arrive as JSON strings containing JSON. */
function parsePayload(p) {
  if (typeof p !== "string") return p;
  try { return JSON.parse(p); } catch (e) { return null; }
}

function handleMessage(msg) {
  const t = msg.eventType;
  const p = msg.payload;
  switch (t) {
    case "system_log": logLine(p, "sys"); break;
    case "utility_log": util(p); break;
    case "available_cars": S.avail = parsePayload(p) || []; renderSide(); break;
    case "car_data": mergeCars(parsePayload(p)); break;
    case "track_data": setTrack(parsePayload(p)); break;
    case "car_tracking_update": onTracking(p); break;
    case "car_segment": if (S.scanActive) S.scanSegs++; break;
    default: break;
  }
}

/* ============================== utility messages ============================== */

function util(p) {
  const tok = String(p).split(":");
  const head = tok[0];
  const join = (a, b) => tok.slice(a, b).join(":");
  if (head === "cc") {
    logLine(`${tok[tok.length - 1]} connected`, "hl");
    refreshCars();
  } else if (head === "cd") {
    const id = join(1);
    logLine(`${carName(id)} disconnected`);
    if (S.race && S.race.phase === "racing") {
      const r = S.race.racers.find((x) => x.id === id);
      if (r && !r.finished) { r.finished = true; r.lost = true; r.finishTime = -1; S.race.results.push(r); }
    }
    S.cars.delete(id);
    refreshCars();
  } else if (head === "deloc") {
    const c = S.cars.get(join(1));
    if (c) { c.trust = -1; c.trackIndex = null; c.frac = 0; renderSide(); }
  } else if (head === "csu") {
    refreshCars();
  } else if (head === "sud") {
    const c = S.cars.get(join(1, -2));
    if (c) { c.speedMMPS = parseInt(tok[tok.length - 2], 10) || 0; renderSide(); }
  } else if (head === "skup") {
    const st = tok[1];
    if (st === "in-progress") {
      S.scanActive = true;
      send("get_track", null);      // partial tracks are published live
    } else if (st === "true") {
      S.scanActive = false;
      logLine("track validated — lining up cars", "hl");
      send("get_track", null);
    } else {
      S.scanActive = false;
      logLine("track scan failed / not valid", "err");
    }
    renderHeader(); renderSide();
  } else if (head === "lu") {
    S.lineupLeft = parseInt(tok[tok.length - 1], 10) || 0;
    logLine(S.lineupLeft ? `lineup: ${S.lineupLeft} car(s) still driving` : "lineup complete — ready to race", "hl");
    renderSide();
  } else if (head === "jump") {
    logLine(`${carName(join(1))} jumped!`);
  } else if (head === "land") {
    const ok = tok[tok.length - 1].toLowerCase() === "true";
    logLine(`${carName(join(1, -1))} ${ok ? "landed it!" : "missed the landing"}`);
  }
}

/* ============================== cars ============================== */

function mergeCars(list) {
  if (!Array.isArray(list)) return;
  for (const c of list) {
    let rec = S.cars.get(c.id);
    if (!rec) { rec = newCar(c.id); S.cars.set(c.id, rec); }
    rec.name = c.name || rec.name;
    rec.model = c.model | 0;
    rec.speedMMPS = c.speedMMPS | 0;
    rec.offsetMM = c.offsetMM || 0;
    rec.charging = !!c.charging;
    rec.onTrack = !!c.onTrack;
    rec.batteryStatus = c.batteryStatus | 0;
    rec.batteryMillivolts = c.batteryMillivolts | 0;
    rec.hasPFeatures = !!c.hasPFeatures;
    if (!rec.colored) {
      rec.colored = true;
      const col = COLORS[rec.colorIdx];
      send("car_s_lights", `${rec.id}:${col.rgb[0]}:${col.rgb[1]}:${col.rgb[2]}`);
    }
  }
  renderSide();
}

function dropCar(id) { S.cars.delete(id); renderSide(); }
function refreshCars() { send("request_cars", null); }
function carName(id) { const c = S.cars.get(id); return c ? c.name : id; }

function setTrack(list) {
  if (!Array.isArray(list) || list.length === 0) { S.track = null; S.path = null; }
  else { S.track = list; S.path = buildPath(list); }
  renderHeader(); renderSide();
}

/* ============================== track geometry ==============================
 * Mirrors the server's grid validator (TrackScanner.ValidateTrackConnects):
 * every piece advances one cell; a Turn advances one then rotates a quarter;
 * a JumpRamp advances two (its Landing contributes none). Tracks that the
 * server validated therefore close cleanly here too.
 */

const DIRV = [[0, 1], [1, 0], [0, -1], [-1, 0]]; // N, E, S, W

function buildPath(segs) {
  const pts = [[0, 0]];
  const meta = [];
  let x = 0, y = 0, dir = 0;
  for (const s of segs) {
    const i0 = pts.length - 1;
    let adv = 1;
    if (s.type === SEG.TURN) {
      x += DIRV[dir][0]; y += DIRV[dir][1];
      pts.push([x, y]);
      dir = (dir + (s.flipped ? 1 : 3)) % 4;   // flipped = clockwise
    } else if (s.type === SEG.RAMP) {
      adv = 2;
      x += DIRV[dir][0] * adv; y += DIRV[dir][1] * adv;
      pts.push([x, y]);
    } else if (s.type === SEG.LAND) {
      // landing contributes no cells (matches the server's validator)
    } else {
      x += DIRV[dir][0]; y += DIRV[dir][1];
      pts.push([x, y]);
    }
    meta.push({ i0, i1: pts.length - 1, type: s.type, flipped: !!s.flipped });
  }
  const last = pts[pts.length - 1];
  const closed = Math.abs(last[0]) < 0.01 && Math.abs(last[1]) < 0.01;
  if (!closed) pts.push([0, 0]); // small drift tolerated; close visually
  return { pts, meta, closed };
}

/* ============================== tracking / laps ============================== */

function onTracking(p) {
  if (!p || !p.carID) return;
  const c = S.cars.get(p.carID);
  if (!c) return;
  const idx = p.trackIndex | 0;
  c.speedMMPS = p.speedMMPS | 0;
  c.offsetMM = p.offsetMM || 0;
  c.trust = (p.trust === undefined) ? 1 : p.trust;
  if (c.trust === -1) { c.trackIndex = null; c.frac = 0; renderSide(); return; }
  const prev = c.trackIndex;
  const len = S.track ? S.track.length : 0;
  if (prev !== null && idx !== prev && len > 0 && idx < prev && (prev - idx) > len * 0.6) {
    lapFor(c);
  }
  if (prev === null || idx !== prev) { c.trackIndex = idx; c.frac = 0; }
  if (S.view === "race" || S.view === "garage") renderSide();
}

function lapFor(c) {
  if (!S.race || S.race.phase !== "racing") return;
  const r = S.race.racers.find((x) => x.id === c.id);
  if (!r || r.finished) return;
  const now = performance.now();
  if (now - (r.lastLap || 0) < 2500) return;   // debounce double wraps
  r.laps++; r.lastLap = now;
  if (r.laps >= S.race.laps) {
    r.finished = true;
    r.finishTime = now - S.race.startedAt;
    S.race.results.push(r);
    send("car_move_update", `${r.id}:0:-`);
    send("car_s_lights", `${r.id}:0:14:0`);
    logLine(`🏁 ${r.name} finished!`, "hl");
    if (S.race.results.length >= S.race.racers.length) endRace();
    else renderSide();
  } else {
    logLine(`${r.name} — lap ${r.laps + 1}/${S.race.laps}`);
    renderSide();
  }
}

/* ============================== race ============================== */

function startRace() {
  const racers = [...S.cars.values()].filter((c) => !c.charging);
  if (racers.length === 0) { logLine("no cars to race", "err"); return; }
  S.race = {
    phase: "countdown",
    goAt: performance.now() + 3000,
    startedAt: 0,
    laps: S.laps,
    battle: S.battle,
    racers: racers.map((c, i) => ({
      id: c.id, name: c.name, colorIdx: c.colorIdx, role: c.role,
      laps: 0, finished: false, lost: false, finishTime: 0, hits: 0,
      slowedUntil: 0, lastLap: 0, lastSent: null,
      baseSpeed: c.role === "you" ? 350 : 430 + ((i * 37) % 120),
    })),
    results: [],
  };
  for (const r of S.race.racers) {
    send("car_s_lights", `${r.id}:14:0:0`);    // red = on the grid
  }
  setView("race");
  logLine("race starting…", "hl");
}

function goTime() {
  S.race.phase = "racing";
  S.race.startedAt = performance.now();
  for (const r of S.race.racers) {
    const col = COLORS[r.colorIdx];
    send("car_s_lights", `${r.id}:${col.rgb[0]}:${col.rgb[1]}:${col.rgb[2]}`);
    send("car_move_update", `${r.id}:${r.baseSpeed}:-`);
    r.lastSent = r.baseSpeed;
  }
  logLine("GO!", "hl");
  renderSide();
}

function endRace() {
  if (!S.race) return;
  S.race.phase = "done";
  for (const r of S.race.racers) send("car_move_update", `${r.id}:0:-`);
  setView("results");
}

function standings() {
  if (!S.race) return [];
  const len = S.track ? S.track.length : 1;
  const list = [...S.race.racers];
  const key = (r) => {
    if (r.lost) return -1e9;                      // DNF: always last
    if (r.finished) return 1e6 + (1e6 - r.finishTime); // earlier finish ranks higher
    return r.laps * len + progOf(r.id);
  };
  list.sort((a, b) => key(b) - key(a));
  return list;
}

function progOf(id) {
  const c = S.cars.get(id);
  if (!c || c.trackIndex === null) return 0;
  return c.trackIndex + Math.min(c.frac, 1);
}

function aiTick() {
  if (!S.race || S.race.phase !== "racing") return;
  const now = performance.now();
  const len = S.track ? S.track.length : 0;
  const leader = S.race.racers.reduce((best, r) => (progOf(r.id) > progOf(best.id) ? r : best), S.race.racers[0]);
  for (const r of S.race.racers) {
    if (r.role !== "ai" || r.finished) continue;
    if (now < r.slowedUntil) continue;
    const c = S.cars.get(r.id);
    if (!c) continue;
    let target = r.baseSpeed;
    if (len > 0 && c.trackIndex !== null) {
      const t1 = S.track[(c.trackIndex + 1) % len];
      const t2 = S.track[(c.trackIndex + 2) % len];
      const tricky = (t1 && (t1.type === SEG.TURN || t1.type === SEG.CRISS)) ||
                     (t2 && t2.type === SEG.TURN);
      if (tricky) target = Math.min(target, 300);
    }
    if (leader && leader !== r && progOf(leader.id) - progOf(r.id) > len) target += 130;
    target = Math.max(200, Math.min(950, target));
    if (r.lastSent === null || Math.abs(target - r.lastSent) > 40) {
      send("car_move_update", `${r.id}:${target}:-`);
      r.lastSent = target;
    }
  }
}

/* human controls -------------------------------------------------------- */

function youRacer() { return S.race && S.race.racers.find((r) => r.role === "you"); }

function setYourSpeed(delta) {
  const r = youRacer();
  if (!r || r.finished || S.race.phase !== "racing") return;
  r.baseSpeed = Math.max(100, Math.min(1000, r.baseSpeed + delta));
  send("car_move_update", `${r.id}:${r.baseSpeed}:-`);
  renderSide();
}

function hopLane(dir) {
  const r = youRacer();
  if (!r || S.race.phase !== "racing") return;
  const c = S.cars.get(r.id);
  if (!c) return;
  let best = 0, bd = 1e9;
  HOP_LANES.forEach((l, i) => { const d = Math.abs(c.offsetMM - l); if (d < bd) { bd = d; best = i; } });
  const ni = Math.max(0, Math.min(HOP_LANES.length - 1, best + dir));
  if (ni !== best) send("car_move_update", `${r.id}:-:${HOP_LANES[ni]}`);
}

function battleFire() {
  if (!S.race || !S.race.battle || S.race.phase !== "racing") return;
  const now = performance.now();
  if (now < S.fireCd) return;
  const you = youRacer();
  if (!you) return;
  const yc = S.cars.get(you.id);
  const len = S.track ? S.track.length : 0;
  S.fireCd = now + 2500;
  if (!yc || yc.trackIndex === null || !len) return;
  let victim = null, best = 1e9;
  for (const r of S.race.racers) {
    if (r === you || r.finished) continue;
    const c = S.cars.get(r.id);
    if (!c || c.trackIndex === null) continue;
    const d = (((progOf(r.id)) - (progOf(you.id))) % len + len) % len;
    if (d > 0.001 && d < len * 0.3 && d < best) { best = d; victim = r; }
  }
  if (!victim) { logLine("no target in range"); return; }
  you.hits++;
  const vc = S.cars.get(victim.id);
  if (vc) vc.speedMMPS = 120;
  victim.slowedUntil = now + 2600;
  send("car_move_update", `${victim.id}:120:-`);
  send("car_s_lights", `${victim.id}:14:0:0`);
  logLine(`💥 ${you.name} hit ${victim.name}!`, "hl");
  setTimeout(() => {
    if (S.race && S.race.phase === "racing" && !victim.finished) {
      const col = COLORS[victim.colorIdx];
      send("car_s_lights", `${victim.id}:${col.rgb[0]}:${col.rgb[1]}:${col.rgb[2]}`);
      send("car_move_update", `${victim.id}:${victim.baseSpeed}:-`);
      victim.lastSent = victim.baseSpeed;
    }
  }, 2600);
  renderSide();
}

/* ============================== keyboard ============================== */

window.addEventListener("keydown", (e) => {
  if (S.view !== "race" || !S.race || S.race.phase !== "racing") return;
  switch (e.key) {
    case "ArrowUp": case "w": case "W": setYourSpeed(150); e.preventDefault(); break;
    case "ArrowDown": case "s": case "S": setYourSpeed(-150); e.preventDefault(); break;
    case "ArrowLeft": case "a": case "A": hopLane(1); e.preventDefault(); break;
    case "ArrowRight": case "d": case "D": hopLane(-1); e.preventDefault(); break;
    case " ": battleFire(); e.preventDefault(); break;
    case "Escape": endRace(); break;
    default: break;
  }
});

/* ============================== rendering: sidebar ============================== */

const side = document.getElementById("side");
const trackChip = document.getElementById("trackChip");
const wsDot = document.getElementById("wsDot");
const consoleBar = document.getElementById("consoleBar");
const consoleLines = document.getElementById("consoleLines");

function setView(v) { S.view = v; renderSide(); }
function renderHeader() {
  wsDot.className = "ws " + (S.wsOn ? "on" : "off");
  if (S.scanActive) { trackChip.textContent = "scanning…"; trackChip.className = "chip warn"; }
  else if (S.track) { trackChip.textContent = `${S.track.length} pieces`; trackChip.className = "chip ok"; }
  else { trackChip.textContent = "no track"; trackChip.className = "chip dim"; }
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function pills(c) {
  let h = "";
  if (c.charging) h += `<span class="pill charging">⚡ charging</span>`;
  else if (c.onTrack) h += `<span class="pill track">on track</span>`;
  else h += `<span class="pill">off track</span>`;
  if (c.batteryStatus === 1) h += `<span class="pill full">full</span>`;
  else if (c.batteryStatus === -1) h += `<span class="pill low">LOW</span>`;
  if (c.batteryMillivolts > 0) {  // live reading (msg 27, 10s poll)
    const cls = c.batteryMillivolts < 3500 ? "low" : (c.batteryMillivolts >= 4100 ? "full" : "");
    h += `<span class="pill ${cls}">${(c.batteryMillivolts / 1000).toFixed(2)} V</span>`;
  }
  if (c.trackIndex === null && c.trust === -1) h += `<span class="pill low">lost</span>`;
  return h;
}

function carCard(c, opts) {
  const col = COLORS[c.colorIdx];
  const o = opts || {};
  let right = "";
  if (o.garage) {
    right = `<div class="speedbox">
        <button class="mini" data-act="slow" data-id="${esc(c.id)}">−</button>
        <span>${c.speedMMPS}</span>
        <button class="mini" data-act="fast" data-id="${esc(c.id)}">+</button>
      </div>
      <button class="mini" data-act="disconn" data-id="${esc(c.id)}">✕</button>`;
  } else if (o.role) {
    right = `<div class="rolebtns">
        <button class="mini ${c.role === "you" ? "sel" : ""}" data-act="roleYou" data-id="${esc(c.id)}">You</button>
        <button class="mini ${c.role === "ai" ? "sel" : ""}" data-act="roleAi" data-id="${esc(c.id)}">AI</button>
      </div>`;
  }
  return `<div class="car-card ${(!c.onTrack && !c.charging) ? "off" : ""}">
    <span class="dot" data-act="color" data-id="${esc(c.id)}" style="background:${col.ui}" title="cycle colour"></span>
    <div class="car-info">
      <b>${esc(c.name)}</b>
      <span class="sub">${MODELS[c.model] || "Car"} · ${esc(String(c.id).slice(-6))}</span>
      <span class="pills">${pills(c)}</span>
    </div>
    ${right}
  </div>`;
}

function renderSide() {
  renderHeader();
  const cars = [...S.cars.values()];
  let h = "";
  if (S.view === "garage") h = viewGarage(cars);
  else if (S.view === "setup") h = viewSetup(cars);
  else if (S.view === "race") h = viewRace();
  else if (S.view === "results") h = viewResults();
  side.innerHTML = h;
}

function viewGarage(cars) {
  let h = `<div class="panel"><h2>Your cars</h2>`;
  if (cars.length === 0) h += `<div class="hint">No cars connected yet — wake a car (button on its underside) and it will appear in “Discovered”.</div>`;
  for (const c of cars) h += carCard(c, { garage: true });
  h += `<h3>Discovered (${S.avail.length})</h3>`;
  for (const a of S.avail) {
    if (S.cars.has(a.id)) continue;
    h += `<div class="car-card">
      <div class="car-info"><b>${MODELS[a.model] || "Car"}</b>
      <span class="sub">${esc(String(a.id).slice(-6))}</span></div>
      <button class="mini" data-act="conn" data-id="${esc(a.id)}">Connect</button>
    </div>`;
  }
  h += `</div>`;

  h += `<div class="panel"><h2>Track</h2>`;
  if (S.track) {
    h += `<div class="row spread"><span>${S.track.length} pieces</span>
      <button class="primary" data-act="toSetup">Race →</button></div>
      <div class="hint">${S.track.map((s) => SEG_NAME[s.type] || "?").join(" · ")}</div>`;
  } else {
    h += `<div class="hint">No map yet. Connect a car, put it on the track and scan — the car drives itself around and learns the layout.</div>`;
  }
  h += `<div class="row" style="margin-top:10px">
      <label class="toggle" style="margin:0">Finish lines
        <input id="finLines" type="number" min="1" max="4" value="${S.finishLines}" style="width:52px;background:var(--card2);border:1px solid var(--line);border-radius:8px;color:var(--text);padding:4px"></label>`;
  if (S.scanActive) {
    h += `<button data-act="cancelScan">Cancel scan</button>
      <div class="hint">Scanning… ${S.scanSegs} segments seen. Cars are driving the layout; the map updates live.</div>`;
  } else {
    h += `<button data-act="scan" ${cars.length === 0 ? "disabled" : ""}>Scan track</button>`;
  }
  h += `</div><div class="hint"><a href="panel.html" style="color:var(--dim)">diagnostics panel →</a></div></div>`;
  return h;
}

function viewSetup(cars) {
  const raceable = cars.filter((c) => !c.charging);
  let h = `<div class="panel"><h2>Race setup</h2>
    <h3>Laps</h3><div class="setup-laps">`;
  for (const n of [3, 5, 10]) {
    h += `<button class="${S.laps === n ? "sel" : ""}" data-act="laps" data-id="${n}">${n}</button>`;
  }
  h += `</div>
    <label class="toggle"><input type="checkbox" id="battleChk" ${S.battle ? "checked" : ""}> Battle mode (fire at the car ahead)</label>
    <h3>Drivers</h3>`;
  if (raceable.length === 0) h += `<div class="hint">No cars connected.</div>`;
  for (const c of raceable) h += carCard(c, { role: true });
  h += `<div class="row spread" style="margin-top:8px">
      <button data-act="lineup">Line up cars</button>
      <span class="hint" style="margin:0">${S.lineupLeft ? S.lineupLeft + " to go" : ""}</span>
    </div>
    <button class="primary bigbtn" data-act="start" ${(!S.track || raceable.length === 0) ? "disabled" : ""}>START RACE</button>
    ${!S.track ? `<div class="hint">A scanned track is required — go back and scan.</div>` : ""}
    <div class="backrow"><button data-act="back">← Garage</button></div>
  </div>`;
  return h;
}

function viewRace() {
  const st = standings();
  let h = `<div class="panel"><h2>Race — ${S.race.laps} laps ${S.race.battle ? "· battle" : ""}</h2>`;
  st.forEach((r, i) => {
    const col = COLORS[r.colorIdx];
    const c = S.cars.get(r.id);
    h += `<div class="standrow ${r.role === "you" ? "me" : ""} ${r.finished ? "fin" : ""}">
      <span class="pos">${i + 1}</span>
      <span class="dot" style="background:${col.ui};width:12px;height:12px"></span>
      <b>${esc(r.name)}</b>
      ${r.finished ? (r.lost ? "⚠ DNF" : "🏁") : `<span class="lap">lap ${Math.min(r.laps + 1, S.race.laps)}/${S.race.laps}</span>`}
      <span class="lap">${c ? c.speedMMPS : 0} mm/s${c && c.batteryMillivolts > 0 ? " · " + (c.batteryMillivolts / 1000).toFixed(1) + "V" : ""}</span>
      ${S.race.battle && r.hits ? `<span class="pill low">${r.hits} hits</span>` : ""}
    </div>`;
  });
  h += `<div class="controls-hint">
      <kbd>↑</kbd>/<kbd>↓</kbd> speed &nbsp; <kbd>←</kbd>/<kbd>→</kbd> lane hop<br>
      ${S.race.battle ? "<kbd>space</kbd> fire &nbsp; " : ""}<kbd>esc</kbd> end race
    </div>
    <button class="bigbtn" data-act="endRace">End race</button>
  </div>`;
  return h;
}

function viewResults() {
  const st = standings();
  const winner = st[0];
  let h = `<div class="panel"><div class="trophy">🏁</div><h2>Results</h2>`;
  st.forEach((r, i) => {
    const col = COLORS[r.colorIdx];
    const t = r.finishTime > 0 ? (r.finishTime / 1000).toFixed(1) + "s" : (r.lost ? "DNF" : "—");
    h += `<div class="result-line">
      <span style="width:22px">${i + 1}.</span>
      <span class="dot" style="background:${col.ui};width:12px;height:12px"></span>
      <b>${esc(r.name)}</b>
      <span class="t">${t}${S.race.battle && r.hits ? ` · ${r.hits} hits` : ""}</span>
    </div>`;
  });
  h += `<div class="backrow">
      <button data-act="again">Race again</button>
      <button data-act="back">Garage</button>
    </div>
    ${winner ? `<div class="hint">Winner: ${esc(winner.name)}</div>` : ""}
  </div>`;
  return h;
}

/* click delegation -------------------------------------------------------- */

side.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  const act = el.dataset.act;
  const id = el.dataset.id;
  switch (act) {
    case "conn": send("connect_car", id); break;
    case "disconn": send("disconnect_car", id); break;
    case "color": {
      const c = S.cars.get(id);
      if (!c) break;
      c.colorIdx = (c.colorIdx + 1) % COLORS.length;
      const col = COLORS[c.colorIdx];
      send("car_s_lights", `${id}:${col.rgb[0]}:${col.rgb[1]}:${col.rgb[2]}`);
      renderSide();
      break;
    }
    case "slow": { const c = S.cars.get(id); if (c) send("car_move_update", `${id}:${Math.max(0, c.speedMMPS - 150)}:-`); break; }
    case "fast": { const c = S.cars.get(id); if (c) send("car_move_update", `${id}:${Math.min(1000, c.speedMMPS + 150)}:-`); break; }
    case "scan": {
      const inp = document.getElementById("finLines");
      S.finishLines = Math.max(1, Math.min(4, parseInt(inp && inp.value, 10) || 1));
      S.scanSegs = 0;
      send("start_track_scan", S.finishLines);
      logLine(`scan started (${S.finishLines} finish line${S.finishLines > 1 ? "s" : ""})`);
      renderSide();
      break;
    }
    case "cancelScan": send("stop_track_scan", null); S.scanActive = false; renderSide(); break;
    case "toSetup": setView("setup"); break;
    case "back": S.race = null; setView("garage"); break;
    case "laps": S.laps = parseInt(id, 10); renderSide(); break;
    case "battleToggle": S.battle = !S.battle; renderSide(); break;
    case "roleYou": {
      for (const c of S.cars.values()) c.role = "ai";
      const c = S.cars.get(id); if (c) c.role = "you";
      renderSide();
      break;
    }
    case "roleAi": { const c = S.cars.get(id); if (c) c.role = "ai"; renderSide(); break; }
    case "lineup": send("lineup", null); logLine("lineup requested"); break;
    case "start": startRace(); break;
    case "endRace": endRace(); break;
    case "again": S.race = null; setView("setup"); break;
    default: break;
  }
});

side.addEventListener("change", (e) => {
  if (e.target.id === "battleChk") { S.battle = e.target.checked; }
});

/* ============================== rendering: map ============================== */

const canvas = document.getElementById("map");
const ctx = canvas.getContext("2d");
const mapMsg = document.getElementById("mapMsg");
let lastFrame = performance.now();

function fitCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr; canvas.height = h * dpr;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function drawMap(now) {
  fitCanvas();
  const w = canvas.clientWidth, h = canvas.clientHeight;
  ctx.clearRect(0, 0, w, h);
  if (!S.path || S.path.pts.length < 2) {
    mapMsg.style.display = S.track ? "none" : "flex";
    if (S.scanActive) mapMsg.textContent = "Scanning… the map appears as the car learns the layout.";
    else mapMsg.textContent = "Put a car on the track, connect it, then scan.";
    return;
  }
  mapMsg.style.display = "none";

  // fit track to canvas
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const p of S.path.pts) {
    x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
    y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
  }
  const pad = 46;
  const sx = (w - pad * 2) / Math.max(x1 - x0, 1);
  const sy = (h - pad * 2) / Math.max(y1 - y0, 1);
  const s = Math.min(sx, sy);
  const ox = (w - (x1 - x0) * s) / 2;
  const oy = (h + (y1 - y0) * s) / 2;
  const X = (x) => ox + (x - x0) * s;
  const Y = (y) => oy - (y - y0) * s;   // canvas y is inverted vs grid north

  // track ribbon
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(X(S.path.pts[0][0]), Y(S.path.pts[0][1]));
  for (let i = 1; i < S.path.pts.length; i++) ctx.lineTo(X(S.path.pts[i][0]), Y(S.path.pts[i][1]));
  ctx.strokeStyle = "#20263a"; ctx.lineWidth = Math.max(14, s * 0.5); ctx.stroke();
  ctx.strokeStyle = "#2a3147"; ctx.lineWidth = Math.max(12, s * 0.46); ctx.stroke();
  // centre dashes
  ctx.setLineDash([9, 12]);
  ctx.strokeStyle = "rgba(255,255,255,.28)"; ctx.lineWidth = 1.6; ctx.stroke();
  ctx.setLineDash([]);

  // start / finish band + piece markers
  const pts = S.path.pts, meta = S.path.meta;
  let startIdx = meta.findIndex((m) => m.type === SEG.FINISH || m.type === SEG.PRE);
  if (startIdx < 0) startIdx = 0;
  const sm = meta[startIdx];
  if (sm && sm.i1 > sm.i0) {
    const p0 = pts[sm.i0], p1 = pts[sm.i1];
    const mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2;
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
    const dl = Math.hypot(dx, dy) || 1;
    const nx = -dy / dl, ny = dx / dl;
    const bw = Math.max(10, s * 0.2);
    ctx.strokeStyle = "#ffffff"; ctx.lineWidth = bw;
    ctx.beginPath();
    ctx.moveTo(X(mx - nx * bw * 1.4), Y(my - ny * bw * 1.4));
    ctx.lineTo(X(mx + nx * bw * 1.4), Y(my + ny * bw * 1.4));
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,.75)";
    ctx.font = "600 11px Segoe UI, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("START", X(mx - nx * 26), Y(my - ny * 26) + 4);
  }
  meta.forEach((m) => {
    if (m.i1 <= m.i0) return;
    const p0 = pts[m.i0], p1 = pts[m.i1];
    const mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2;
    if (m.type === SEG.CRISS) {
      ctx.strokeStyle = "rgba(255,201,77,.9)"; ctx.lineWidth = 2.5;
      const r = Math.max(5, s * 0.12);
      ctx.beginPath(); ctx.moveTo(X(mx - r), Y(my - r)); ctx.lineTo(X(mx + r), Y(my + r));
      ctx.moveTo(X(mx + r), Y(my - r)); ctx.lineTo(X(mx - r), Y(my + r)); ctx.stroke();
    } else if (m.type === SEG.RAMP) {
      ctx.strokeStyle = "rgba(255,75,60,.9)"; ctx.lineWidth = 2.5;
      const dx = (p1[0] - p0[0]) * 0.28, dy = (p1[1] - p0[1]) * 0.28;
      ctx.beginPath();
      ctx.moveTo(X(p0[0] + dx), Y(p0[1] + dy)); ctx.lineTo(X(p1[0] - dx), Y(p1[1] - dy));
      ctx.stroke();
    }
  });

  // cars
  const r = Math.max(6, s * 0.17);
  for (const c of S.cars.values()) {
    if (S.race && S.race.phase !== "idle") {
      const rr = S.race.racers.find((x) => x.id === c.id);
      if (!rr) continue;
    }
    if (c.trackIndex === null || !S.path || S.path.meta.length === 0) continue;
    const m = S.path.meta[c.trackIndex % S.path.meta.length];
    if (!m || m.i1 <= m.i0) continue;
    const p0 = pts[m.i0], p1 = pts[m.i1];
    const f = Math.min(c.frac, 1);
    const px = X(p0[0] + (p1[0] - p0[0]) * f);
    const py = Y(p0[1] + (p1[1] - p0[1]) * f);
    const col = COLORS[c.colorIdx].ui;
    ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fillStyle = col; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = c.trust === -1 ? "rgba(255,255,255,.25)" : "#0b0e14"; ctx.stroke();
    if (c.role === "you" || S.cars.size <= 3) {
      ctx.fillStyle = "rgba(255,255,255,.92)";
      ctx.font = "600 11px Segoe UI, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(c.name, px, py - r - 5);
    }
  }

  // countdown overlay
  if (S.race && S.race.phase === "countdown") {
    const left = S.race.goAt - now;
    const n = Math.ceil(left / 1000);
    ctx.fillStyle = "rgba(11,14,20,.55)"; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#fff"; ctx.textAlign = "center";
    ctx.font = "800 110px Segoe UI, sans-serif";
    ctx.fillText(n > 0 ? String(n) : "GO!", w / 2, h / 2 + 38);
  }
}

/* ============================== main loop ============================== */

function frame(now) {
  const dt = Math.min(0.25, (now - lastFrame) / 1000);
  lastFrame = now;

  // countdown
  if (S.race && S.race.phase === "countdown" && now >= S.race.goAt) goTime();

  // dead-reckon car progress within the current segment
  if (S.path && S.path.meta.length) {
    for (const c of S.cars.values()) {
      if (c.trackIndex === null || c.trust === -1) continue;
      const m = S.path.meta[c.trackIndex % S.path.meta.length];
      const segLen = (m && m.i1 > m.i0)
        ? Math.hypot(S.path.pts[m.i1][0] - S.path.pts[m.i0][0],
                     S.path.pts[m.i1][1] - S.path.pts[m.i0][1]) : 1;
      c.frac += (c.speedMMPS / 1000) * dt / (segLen * UNIT_MM);
      if (c.frac > 1.25) c.frac = 1.25;
    }
  }
  drawMap(now);
  requestAnimationFrame(frame);
}

/* periodic housekeeping: car list / battery refresh */
setInterval(() => {
  if (!S.wsOn) return;
  if (S.view === "garage" || S.view === "setup") send("get_available_cars", null);
  if (S.view === "race" && S.race && S.race.phase === "racing") send("request_cars", null);
}, 3000);
setInterval(aiTick, 700);

/* ============================== console ============================== */

function logLine(text, cls) {
  S.logs.push({ t: String(text), c: cls || "" });
  if (S.logs.length > 120) S.logs.shift();
  renderConsole();
}

function renderConsole() {
  const expanded = consoleBar.classList.contains("expanded");
  const n = expanded ? 120 : 3;
  consoleLines.innerHTML = S.logs.slice(-n)
    .map((l) => `<div class="${l.c}">${esc(l.t)}</div>`).join("");
}

consoleBar.addEventListener("click", () => {
  consoleBar.classList.toggle("expanded");
  renderConsole();
});

/* ============================== boot ============================== */

window.addEventListener("beforeunload", () => {
  try { send("client_closed", null); } catch (e) { /* noop */ }
});

wsConnect();
renderSide();
logLine("Overdrive 2D web client — waiting for server…");
requestAnimationFrame(frame);
