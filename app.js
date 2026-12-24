"use strict";
/* OpenGym-Ranking – Bedienung im Browser.
   Der ganze Datenstand liegt in D. Jede Änderung läuft über commit(): ändern, neu zeichnen und sofort
   speichern (der Server prüft den Stand und schreibt daten/opengym.json). Auswertungen und
   Teamvorschläge rechnet der Server (ranking/statistik.py, ranking/vorschlag.py).
   Klicks: data-act="…" → ACT, Änderungen an Feldern: data-chg="…" → CHG. */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;

let D = null, META = {}, REV = null;
const VIEWS = ["termine", "rangliste", "konstellationen", "spieler"];
let view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : (localStorage.getItem("og_view") || "termine");
let curSession = localStorage.getItem("og_session") || null;
let curPlayer = localStorage.getItem("og_player") || null;
let period = {key: "all", von: "", bis: ""};
let prop = null;                       // {session, sig, res} – zuletzt berechnete Vorschläge
let propTeams = 0, propMode = null;
let stats = null, statsKey = "", statsLoading = false;
let detail = null, detailKey = "", detailLoading = false;
let rankSort = {k: "wins_per_session", d: -1};
let pairSort = {k: "rate", d: -1};
let minSessions = 1, minPairGames = 3, pairPlayer = "";
let showInactive = false, newPlayerOpen = false;
let saving = false, dirty = null, offline = false;

// --------------------------------------------------------------------------- Hilfen

function uid(prefix) { return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function today() { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); }
function fmtDate(iso, withYear = true) {
  const d = new Date(iso + "T12:00:00");
  return d.toLocaleDateString("de-DE", withYear ? {weekday: "short", day: "2-digit", month: "2-digit", year: "numeric"}
                                                : {weekday: "short", day: "2-digit", month: "2-digit"});
}
function pct(x) { return x == null ? "–" : Math.round(x * 100) + " %"; }
function num(x, d = 2) { return x == null ? "–" : x.toFixed(d).replace(".", ","); }
function key(name) { return name.normalize("NFC").toLocaleLowerCase("de").split(/\s+/).filter(Boolean).join(" "); }
function cleanName(s) { return String(s || "").split(/\s+/).filter(Boolean).join(" "); }
const player = id => D.players.find(p => p.id === id);
const pname = id => (player(id) || {}).name || "?";
const session = id => D.sessions.find(s => s.id === id);
const gTag = p => p && p.gender ? `<span class="g">${p.gender}</span>` : "";
const byName = (a, b) => pname(a).localeCompare(pname(b), "de");
const playersSorted = () => [...D.players].sort((a, b) => a.name.localeCompare(b.name, "de"));
function presentIds(s) { return [...new Set([...s.present, ...s.teams.flatMap(t => t.players)])]; }
function teamOf(s, pid) { return s.teams.find(t => t.players.includes(pid)); }
function autoTeams(n, fields) {   // wie ranking/vorschlag.py team_count – immer gerade (2, 4, 6 …)
  const size = META.team_size || 6, min = META.min_team || 4;   // aus ranking/konfig.py
  let t = Math.max(2, Math.ceil(n / size));
  t += t % 2;
  if (t < 2 * fields) { const more = Math.min(2 * fields, Math.floor(n / min)); t = Math.max(t, more - more % 2); }
  return Math.min(t, n - n % 2);
}

let msgTimer = null;
function showMsg(text, isErr = false, sticky = false) {
  const m = $("#msg");
  m.textContent = text; m.className = "msg" + (isErr ? " err" : ""); m.hidden = false;
  clearTimeout(msgTimer);
  if (!sticky) msgTimer = setTimeout(() => { m.hidden = true; }, isErr ? 9000 : 4500);
}
function setStatus(t, err = false) { const s = $("#status"); s.textContent = t; s.className = "status" + (err ? " err" : ""); }
function ask(text, yes = "OK", no = "Abbrechen") {
  return new Promise(res => {
    const d = $("#dlg");
    $("#dlgText").textContent = text; $("#dlgYes").textContent = yes; $("#dlgNo").textContent = no;
    d.returnValue = "";
    d.onclose = () => res(d.returnValue === "yes");
    d.showModal();
  });
}

// Handy-Version: dort beantwortet lokal.js dieselben Anfragen im Browser (kein Python-Server).
const LOKAL = window.OG_LOKAL || null;

async function api(path, body) {
  if (LOKAL) return LOKAL.api(path, body);
  const opt = body === undefined ? {} :
    {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)};
  let r;
  try { r = await fetch(path, opt); }
  catch (e) { throw new Error("Keine Verbindung zum Programm – läuft das schwarze Fenster „OpenGym-Ranking“ noch?"); }
  let j = {};
  try { j = await r.json(); } catch (e) { /* keine JSON-Antwort */ }
  if (!r.ok) { const err = new Error(j.error || `Fehler ${r.status}`); err.data = j; err.status = r.status; throw err; }
  return j;
}

// --------------------------------------------------------------------------- Laden und Speichern

function applyMeta(j) {
  META = j; REV = j.rev;
  const u = $("#undoBtn"), r = $("#redoBtn");
  u.disabled = !j.undo; u.title = j.undo ? `Rückgängig: ${j.undo} (Strg+Z)` : "Rückgängig";
  r.disabled = !j.redo; r.title = j.redo ? `Wiederholen: ${j.redo} (Strg+Y)` : "Wiederholen";
  $("#foot").textContent = `OpenGym-Ranking ${j.version} · Daten: ${j.file} · jede Änderung wird sofort gespeichert`;
}

async function load() {
  try {
    const j = await api("/api/data");
    D = j.data; applyMeta(j);
    if (LOKAL) $("[data-act=quit]").hidden = true;   // eine Handy-App wird nicht „beendet“
    if (j.notice) { showMsg(j.notice, true, true); api("/api/notice_seen", {}).catch(() => {}); }
    const y = String(new Date().getFullYear());
    if (j.years.includes(y)) period = {key: y, von: `${y}-01-01`, bis: `${y}-12-31`};
    if (!session(curSession)) curSession = D.sessions.length ? D.sessions[D.sessions.length - 1].id : null;
    propMode = D.settings.mode;
    setStatus("✓ gespeichert");
    render();
  } catch (e) {
    setStatus("keine Verbindung", true);
    showMsg(e.message, true, true);
  }
}

function sortData() {   // gleiche Reihenfolge wie der Server (sonst würde nach jedem Speichern neu gezeichnet)
  D.players.sort((a, b) => cmp(key(a.name), key(b.name)));
  D.sessions.sort((a, b) => cmp(a.date, b.date) || cmp(a.id, b.id));
}

// Änderungen seit dem letzten Absenden (als Funktionen). Lehnt der Server einen Stand ab, werden die
// Änderungen, die während des Speicherns dazukamen, auf den gespeicherten Stand neu angewendet.
let pending = [];

function commit(label, fn) {
  fn(D);
  sortData();
  dirty = label;
  pending.push(fn);
  render();
  flush();
}

async function flush() {
  if (saving || !dirty || offline) return;
  saving = true;
  const label = dirty, sent = pending;
  dirty = null; pending = [];
  setStatus("speichert …");
  try {
    const j = await api("/api/save", {rev: REV, data: D, label});
    applyMeta(j);
    if (!dirty && JSON.stringify(j.data) !== JSON.stringify(D)) { D = j.data; render(); }
    else renderIfNotEditing();
    setStatus("✓ gespeichert " + new Date().toLocaleTimeString("de-DE", {hour: "2-digit", minute: "2-digit"}));
  } catch (e) {
    if (e.data && e.data.data) {            // anderer Stand (zweites Fenster): gespeicherten Stand zeigen
      D = e.data.data; applyMeta(e.data); dirty = null; pending = [];
      render(); showMsg(e.message, true, true); setStatus("neu geladen", true);
    } else if (e.status === 400) {          // Server lehnt die Änderung ab: gespeicherten Stand zurückholen
      showMsg("Nicht gespeichert: " + e.message, true, true);
      try {
        const j = await api("/api/data");
        const later = pending;                // inzwischen gemachte Änderungen nicht verlieren
        D = j.data; applyMeta(j); pending = [];
        let kept = 0;
        for (const fn of later) {
          try { fn(D); pending.push(fn); kept++; } catch (e3) { /* passt nicht mehr zum gespeicherten Stand */ }
        }
        sortData();
        if (!kept) dirty = null;
        render();
        setStatus(kept ? "speichert …" : "✓ gespeichert");
      } catch (e2) { setStatus("keine Verbindung", true); }
    } else {                                // keine Verbindung: später erneut versuchen
      dirty = dirty || label; pending = [...sent, ...pending]; offline = true;
      setStatus("⚠ NICHT gespeichert – keine Verbindung", true);
      showMsg(e.message, true);
      setTimeout(() => { offline = false; flush(); }, 4000);
    }
  } finally {
    saving = false;
    if (dirty && !offline) flush();
  }
}

async function undoRedo(which) {
  if (dirty || saving) { showMsg("Einen Moment – die letzte Änderung wird noch gespeichert."); return; }
  try {
    const j = await api("/api/" + which, {});
    D = j.data; applyMeta(j); prop = null;
    render(); showMsg(j.message); setStatus("✓ gespeichert");
  } catch (e) { showMsg(e.message, true); }
}

// Auswertungen vom Server (nach jeder gespeicherten Änderung neu)
function needStats() {
  const k = `${period.von}|${period.bis}|${REV}`;
  if (stats && statsKey === k) return true;
  if (!statsLoading) {
    statsLoading = true;
    api(`/api/stats?von=${encodeURIComponent(period.von)}&bis=${encodeURIComponent(period.bis)}`)
      .then(j => { stats = j; statsKey = k; })
      .catch(e => { stats = {players: [], pairs: [], teams: []}; statsKey = k; showMsg(e.message, true); })
      .finally(() => { statsLoading = false; render(); });
  }
  return !!stats;   // alte Zahlen zeigen, bis die neuen da sind
}
function needDetail(pid) {
  const k = `${pid}|${period.von}|${period.bis}|${REV}`;
  if (detail && detailKey === k) return true;
  if (!detailLoading) {
    detailLoading = true;
    api(`/api/player?id=${encodeURIComponent(pid)}&von=${encodeURIComponent(period.von)}&bis=${encodeURIComponent(period.bis)}`)
      .then(j => { detail = j; detailKey = k; })
      .catch(e => { detail = {history: [], partners: []}; detailKey = k; showMsg(e.message, true); })
      .finally(() => { detailLoading = false; render(); });
  }
  return detail && detailKey.startsWith(pid + "|");
}
// Nach dem Speichern: Auswertungs-Ansichten neu zeichnen (neue Zahlen). Die Terminseite nicht –
// sie zeigt schon den eigenen Stand, und ein Neuzeichnen würde Eingabefelder unterbrechen.
function renderIfNotEditing() { if (view !== "termine") render(); }

// --------------------------------------------------------------------------- Zeichnen

function render() {
  if (!D) return;
  $$("#tabs button").forEach(b => b.classList.toggle("sel", b.dataset.v === view));
  const a = document.activeElement, fk = a && a.dataset ? a.dataset.fk : null;
  const y = window.scrollY;
  const fn = {termine: renderTermine, rangliste: renderRang, konstellationen: renderKonst, spieler: renderSpieler}[view] || renderTermine;
  fn($("#view"));
  window.scrollTo(0, y);
  if (fk) { const el = $(`[data-fk="${CSS.escape(fk)}"]`); if (el) el.focus(); }
}

// ---- Termine

function renderTermine(v) {
  const s = session(curSession);
  v.innerHTML = `<div class="cols"><aside class="card">${sessionList()}</aside><section>${s ? sessionEditor(s) :
    `<div class="card"><h3>Willkommen</h3><p>Links ein Datum wählen und <b>„+ Neuer Termin“</b> klicken.</p>
     <p class="note">Spieler lassen sich direkt beim Termin anlegen („+ Neuer Spieler“) oder unter „👤 Spieler“ als
     ganze Liste einfügen. Alles wird sofort gespeichert – die App kann jederzeit geschlossen werden.</p></div>`}</section></div>`;
}

function sessionList() {
  let html = `<h3>Termine <small>${D.sessions.length}</small></h3>
    <div class="row"><input type="date" id="newDate" value="${today()}"><button class="primary" data-act="newSession">+ Neuer Termin</button></div>
    <div class="slist">`;
  let year = null;
  for (const s of [...D.sessions].reverse()) {
    const y = s.date.slice(0, 4);
    if (y !== year) { html += `<div class="yh">${y}</div>`; year = y; }
    const res = s.teams.some(t => t.wins || t.losses);
    html += `<button class="srow ${s.id === curSession ? "sel" : ""}" data-act="openSession" data-id="${s.id}">
      <b>${fmtDate(s.date, false)}</b><small>${presentIds(s).length} Spieler · ${s.teams.length} Teams · ${res ? "Ergebnisse ✓" : "ohne Ergebnis"}</small></button>`;
  }
  if (!D.sessions.length) html += `<p class="note">Noch keine Termine.</p>`;
  return html + "</div>";
}

function sessionEditor(s) { return cardHead(s) + cardPresent(s) + cardPropose(s) + cardTeams(s); }

function cardHead(s) {
  let f = "";
  for (let i = 1; i <= (META.max_fields || 4); i++)
    f += `<button class="${s.fields === i ? "sel" : ""}" data-act="sessFields" data-v="${i}">${i}</button>`;
  return `<div class="card"><div class="row">
    <h3 style="margin:0">Termin</h3>
    <input type="date" value="${s.date}" data-chg="sessDate" data-fk="sdate">
    <span class="note">${fmtDate(s.date)}</span>
    <span class="note" style="margin-left:12px">Felder:</span><span class="seg">${f}</span>
    <span class="spacer"></span><button class="danger" data-act="delSession">Termin löschen</button></div>
    <textarea data-chg="sessNote" data-fk="snote" placeholder="Notiz zum Termin (optional) – z. B. Halle, Besonderheiten, wer früher ging …">${esc(s.note)}</textarea></div>`;
}

function genderCount(ids) {
  let w = 0, m = 0;
  ids.forEach(id => { const p = player(id); if (p && p.gender === "w") w++; if (p && p.gender === "m") m++; });
  return w || m ? ` · ${w} w, ${m} m` : "";
}
function previousSession(s) {
  for (let k = D.sessions.indexOf(s) - 1; k >= 0; k--)
    if (presentIds(D.sessions[k]).length) return D.sessions[k];
  return null;
}

function cardPresent(s) {
  const pres = new Set(presentIds(s));
  const inTeam = new Set(s.teams.flatMap(t => t.players));
  const all = playersSorted();
  const shown = all.filter(p => p.active || pres.has(p.id) || showInactive);
  const inactive = all.filter(p => !p.active && !pres.has(p.id)).length;
  const chips = shown.map(p => `<button class="chip ${pres.has(p.id) ? "on" : ""} ${inTeam.has(p.id) ? "inteam" : ""} ${p.active ? "" : "inactive"}"
      data-act="togglePresent" data-id="${p.id}" data-name="${esc(key(p.name))}"
      title="${inTeam.has(p.id) ? "steht in " + esc(teamOf(s, p.id).name) : ""}">${esc(p.name)}${gTag(p)}</button>`).join("");
  const prev = previousSession(s);
  return `<div class="card"><h3>Wer ist da? <small>${pres.size} ausgewählt${genderCount(pres)}</small></h3>
    <div class="row"><input type="search" id="pfilter" placeholder="Name suchen … (Enter wählt aus)" data-fk="pfilter" autocomplete="off">
    <button data-act="presentPrev" ${prev ? `title="wie am ${fmtDate(prev.date)}"` : "disabled"}>Wie letztes Mal</button>
    <button data-act="presentNone" ${s.present.length ? "" : "disabled"}>Alle abwählen</button>
    <button data-act="toggleNewPlayer">${newPlayerOpen ? "× Schließen" : "+ Neuer Spieler"}</button>
    ${inactive ? `<label class="note"><input type="checkbox" data-chg="showInactive" ${showInactive ? "checked" : ""}> inaktive zeigen (${inactive})</label>` : ""}</div>
    ${newPlayerOpen ? newPlayerForm("here") : ""}
    <div class="chips" id="chips">${chips || `<span class="note">Noch keine Spieler – „+ Neuer Spieler“ oder unter „👤 Spieler“ eine Liste einfügen.</span>`}</div></div>`;
}

function newPlayerForm(where) {
  return `<div class="newp row"><input id="npName_${where}" placeholder="Name" data-fk="np_${where}" data-enter="addPlayer" data-where="${where}" autocomplete="off" maxlength="60">
    <select id="npG_${where}"><option value="">w/m?</option><option value="w">w</option><option value="m">m</option></select>
    <select id="npL_${where}" title="Einstufung: nur Startwert für Teamvorschläge, bis genug Ergebnisse da sind">
      <option value="normal">normal</option><option value="stark">stark</option><option value="schwach">schwach</option></select>
    <button class="primary" data-act="addPlayer" data-where="${where}">Hinzufügen</button>
    ${where === "here" ? `<span class="note">wird gleich als anwesend markiert</span>` : ""}</div>`;
}

function sig(s) { return presentIds(s).sort().join(",") + `|${s.fields}|${propTeams}|${propMode}`; }

function cardPropose(s) {
  const n = presentIds(s).length;
  const auto = n >= 2 ? autoTeams(n, s.fields) : 0;
  let opts = `<option value="0">Teams: automatisch${auto ? ` (${auto})` : ""}</option>`;
  if (propTeams > n || propTeams % 2) propTeams = 0;
  for (let t = 2; t <= Math.min(n, Math.max(6, auto)); t += 2) opts += `<option value="${t}" ${propTeams === t ? "selected" : ""}>${t} Teams</option>`;
  const modes = Object.entries(META.modes || {}).map(([k, m]) =>
    `<button class="${propMode === k ? "sel" : ""}" data-act="propMode" data-v="${k}" title="${esc(m.desc)}">${esc(m.label)}</button>`).join("");
  const mine = prop && prop.session === s.id;
  let body;
  if (mine) {
    body = (prop.sig !== sig(s) ? `<p class="warn">Anwesenheit, Felder oder Einstellungen haben sich geändert – bitte neu berechnen.</p>` : "")
      + proposalsHtml(prop.res);
  } else {
    body = `<p class="note">${n < 2 ? "Erst oben auswählen, wer da ist." :
      `Berücksichtigt die bisherige Bilanz jedes Spielers (Stärke), Frauen/Männer und wer in den letzten ${META.repeat_sessions || 10} Terminen zusammen im Team war.`}</p>`;
  }
  return `<div class="card"><h3>Teamvorschläge <small>nur Vorschläge – übernommen wird erst per Klick</small></h3>
    <div class="row"><select data-chg="propTeams">${opts}</select><span class="seg">${modes}</span>
    <button class="primary" data-act="propose" ${n < 2 ? "disabled" : ""}>${mine ? "↻ Neue Vorschläge" : "Vorschläge berechnen"}</button></div>${body}</div>`;
}

function proposalsHtml(res) {
  const sizes = res.sizes.length > 1 ? `${res.sizes[0]}–${res.sizes[res.sizes.length - 1]}` : res.sizes[0];
  const fieldsUsed = res.playing / 2;
  let html = `<p class="note">${res.teams} Teams à ${sizes} Spieler · ${fieldsUsed} Feld${fieldsUsed === 1 ? "" : "er"} belegt${
    res.waiting ? ` · ${res.waiting} Team${res.waiting === 1 ? " wartet" : "s warten"} (Wechsel nach Absprache, z. B. Sieger bleibt drin)` : ""}.
    „Ø“ = erwartete Siegquote aus der bisherigen Bilanz.</p><div class="props">`;
  res.proposals.forEach((p, i) => {
    html += `<div class="prop"><h4>Vorschlag ${i + 1} <small title="Abstand zwischen stärkstem und schwächstem Team">Unterschied ${Math.round(p.spread * 100)} %-Pkt. · ${p.repeat_pairs} Paare wie zuletzt</small></h4>`;
    p.teams.forEach((t, k) => {
      const playing = k < res.playing;
      html += `<div class="pteam ${playing ? "" : "wait"}"><b>Team ${k + 1}</b> <small class="note">Ø ${pct(t.strength)} · ${
        playing ? "Feld " + (Math.floor(k / 2) + 1) : "wartet"}${t.women || t.men ? ` · ${t.women} w, ${t.men} m` : ""}</small>
        <ul>${t.names.map(nm => `<li>${esc(nm)}</li>`).join("")}</ul></div>`;
    });
    html += `<button data-act="takeProposal" data-i="${i}">Diesen Vorschlag übernehmen</button></div>`;
  });
  return html + "</div>";
}

function cardTeams(s) {
  const pres = presentIds(s);
  const inTeam = new Set(s.teams.flatMap(t => t.players));
  const without = pres.filter(id => !inTeam.has(id)).sort(byName);
  const chk = teamCheck(s);
  let html = `<div class="card"><h3>Teams &amp; Ergebnisse <small>Siege und Niederlagen je Team – jeder Spieler bekommt die Bilanz seines Teams</small></h3>`;
  if (!s.teams.length) html += `<p class="note">Noch keine Teams. Oben einen Vorschlag übernehmen oder Teams von Hand anlegen.</p>`;
  html += `<div class="tgrid">${s.teams.map(t => teamCard(s, t, without, chk.teams[t.id])).join("")}</div>
    ${teamCheckHtml(s, chk)}
    ${s.teams.length % 2 ? `<p class="warn">${s.teams.length} Teams – ungerade. Es gibt immer 2, 4 oder 6 Teams: bitte ein Team anlegen oder löschen.</p>` : ""}
    <div class="row" style="margin-top:10px"><button data-act="addTeam">+ ${s.teams.length % 2 ? "1 Team" : "2 Teams"} anlegen</button>
    ${s.teams.some(t => t.wins || t.losses) ? `<button class="danger" data-act="resetScores">Ergebnisse auf 0</button>` : ""}</div>`;
  if (s.teams.length >= 2) html += matchTable(s);
  if (without.length && s.teams.length)
    html += `<p class="warn">Da, aber ohne Team (zählt nicht als Teilnahme): ${without.map(id => esc(pname(id))).join(", ")}</p>`;
  return html + "</div>";
}

// ---- Teamcheck: Wie ausgeglichen sind die Teams, und wer stand zuletzt schon oft zusammen?
//      Nur ein Hinweis, ändert nichts. „Zuletzt“ = die letzten META.repeat_sessions Termine vor diesem –
//      dieselbe Regel wie bei den Teamvorschlägen (ranking/vorschlag.py recent_mates), damit „Paare wie
//      zuletzt“ dort und hier dieselbe Zahl ergibt.

function recentTogether(s) {   // {„id1|id2“: an wie vielen der letzten Termine zusammen im Team}
  const earlier = D.sessions.filter(x => x.id !== s.id && x.date <= s.date).slice(-(META.repeat_sessions || 10));
  const cnt = {};
  earlier.forEach(x => x.teams.forEach(t => {
    const p = [...t.players].sort();
    for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) cnt[p[i] + "|" + p[j]] = (cnt[p[i] + "|" + p[j]] || 0) + 1;
  }));
  return {cnt, sessions: earlier.length, withResults: earlier.filter(x => x.matches.length).length};
}

function teamCheck(s) {
  const {cnt, sessions, withResults} = recentTogether(s);
  const teams = {};
  let pairs = 0;
  s.teams.forEach(t => {
    const p = [...t.players].sort(), list = [];
    for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) {
      const c = cnt[p[i] + "|" + p[j]];
      if (c) list.push({a: p[i], b: p[j], c});
    }
    list.sort((x, y) => y.c - x.c || byName(x.a, y.a) || byName(x.b, y.b));
    teams[t.id] = list;
    pairs += list.length;
  });
  const avgs = s.teams.filter(t => t.players.length).map(t => teamProfile(t.players).avg);
  const spread = avgs.length > 1 ? Math.max(...avgs) - Math.min(...avgs) : null;
  return {teams, pairs, spread, sessions, withResults};
}

function teamCheckHtml(s, chk) {
  if (s.teams.filter(t => t.players.length).length < 2) return "";
  const pts = Math.round(chk.spread * 100);
  const [label, cls] = chk.spread < 0.05 ? ["ausgeglichen", ""] : chk.spread < 0.10 ? ["leicht unterschiedlich", ""]
                                                                                      : ["deutlich unterschiedlich", "warn"];
  const lines = s.teams.filter(t => chk.teams[t.id].length).map(t => {
    const list = chk.teams[t.id], often = list.filter(x => x.c >= 2), once = list.length - often.length;
    const named = often.map(x => `${esc(pname(x.a))} + ${esc(pname(x.b))} (${x.c}×)`).join(", ");
    const rest = !once ? "" : often.length ? ` und ${once} weitere${once === 1 ? "s Paar" : ""} je 1×` : `${once} Paar${once === 1 ? "" : "e"} je 1×`;
    return `<div><b>${esc(t.name)}:</b> ${named}${rest}</div>`;
  }).join("");
  return `<div class="tcheck"><div><b>Teamcheck</b> <span class="note">– nur zur Information</span></div>
    <div>Stärke-Unterschied <b class="${cls}">${pts} %-Pkt.</b> (${label})
      <span class="note">– Abstand zwischen stärkstem und schwächstem Team (Ø erwartete Siegquote)</span></div>
    <div>Paare wie zuletzt: <b>${chk.pairs}</b> <span class="note">– standen in den letzten ${chk.sessions} Termin${chk.sessions === 1 ? "" : "en"}
      schon zusammen in einem Team</span></div>
    ${!chk.sessions ? `<div class="note">Noch keine früheren Termine – Wiederholungen gibt es erst ab dem zweiten Termin.</div>` : lines}
    ${chk.withResults < 5 ? `<div class="note">Erst ${chk.withResults} frühere${chk.withResults === 1 ? "r" : ""} Termin${chk.withResults === 1 ? "" : "e"} mit Ergebnissen: Die Stärke beruht noch
      vor allem auf der Einstufung (schwach/normal/stark) und wird mit jedem Termin genauer.</div>` : ""}</div>`;
}

// ---- Ergebnisse je Paarung (jeder gegen jeden). Quelle der Wahrheit sind s.matches;
//      die Bilanz je Team (wins/losses) wird daraus berechnet – genauso wie im Server (daten.py).

function findMatch(s, a, b) { return s.matches.find(m => (m.a === a && m.b === b) || (m.a === b && m.b === a)); }
function matchScore(s, a, b) { const m = findMatch(s, a, b); return !m ? [0, 0] : m.a === a ? [m.wa, m.wb] : [m.wb, m.wa]; }

function derive(s) {
  const order = Object.fromEntries(s.teams.map((t, i) => [t.id, i]));
  s.matches = s.matches.filter(m => m.a in order && m.b in order && m.a !== m.b && (m.wa || m.wb));
  const k = m => [Math.min(order[m.a], order[m.b]), Math.max(order[m.a], order[m.b])];
  s.matches.sort((x, y) => k(x)[0] - k(y)[0] || k(x)[1] - k(y)[1]);
  s.teams.forEach(t => { t.wins = 0; t.losses = 0; });
  s.matches.forEach(m => {
    const A = s.teams[order[m.a]], B = s.teams[order[m.b]];
    A.wins += m.wa; A.losses += m.wb; B.wins += m.wb; B.losses += m.wa;
  });
}

function addWin(s, winner, loser, d) {
  let m = findMatch(s, winner, loser);
  if (!m) { if (d < 0) return; m = {a: winner, b: loser, wa: 0, wb: 0}; s.matches.push(m); }
  const key = m.a === winner ? "wa" : "wb";
  m[key] = Math.max(0, Math.min(99, m[key] + d));
  derive(s);
}

function matchTable(s) {
  const T = s.teams;
  let rows = "", played = 0, total = 0, games = 0;
  for (let i = 0; i < T.length; i++) for (let j = i + 1; j < T.length; j++) {
    const a = T[i], b = T[j], [x, y] = matchScore(s, a.id, b.id);
    total++; games += x + y; if (x || y) played++;
    const res = !(x || y) ? `<span class="note">noch offen</span>`
      : x > y ? `<b>${esc(a.name)}</b> gewinnt` : y > x ? `<b>${esc(b.name)}</b> gewinnt` : "unentschieden";
    rows += `<tr class="${x || y ? "" : "open"}">
      <td class="n"><button class="win" data-act="hit" data-a="${a.id}" data-b="${b.id}" data-fk="h_${a.id}_${b.id}">🏆 ${esc(a.name)}</button></td>
      <td class="sc"><button class="small" data-act="unhit" data-a="${a.id}" data-b="${b.id}" ${x ? "" : "disabled"} title="einen Sieg von ${esc(a.name)} zurücknehmen">−</button>
        <b>${x} : ${y}</b>
        <button class="small" data-act="unhit" data-a="${b.id}" data-b="${a.id}" ${y ? "" : "disabled"} title="einen Sieg von ${esc(b.name)} zurücknehmen">−</button></td>
      <td><button class="win" data-act="hit" data-a="${b.id}" data-b="${a.id}" data-fk="h_${b.id}_${a.id}">🏆 ${esc(b.name)}</button></td>
      <td>${res}</td></tr>`;
  }
  return `<div class="quick"><div><b>Ergebnisse – jeder gegen jeden</b> <span class="note">– je Paarung den Sieger anklicken.
    Meist reicht ein Spiel je Paarung; wurde eine Paarung öfter gespielt (z. B. 2:2 bei nur zwei Teams), einfach mehrmals klicken.
    Falsch geklickt: „−“ oder ↶ oben rechts.</span></div>
    <table class="mt"><tbody>${rows}</tbody></table>
    <div class="note">${played} von ${total} Paarung${total === 1 ? "" : "en"} gespielt · ${games} Spiel${games === 1 ? "" : "e"} eingetragen.
    Nicht gespielte Paarungen zählen einfach nicht.</div></div>`;
}

function teamCard(s, t, without, repeats = []) {
  const g = t.wins + t.losses;
  const others = s.teams.filter(x => x.id !== t.id);
  const li = [...t.players].sort(byName).map(pid => `<li><span>${esc(pname(pid))}${gTag(player(pid))}</span>
    <select data-chg="movePlayer" data-pid="${pid}" data-tid="${t.id}" title="verschieben oder entfernen"><option value="">…</option>
    ${others.map(o => `<option value="${o.id}">→ ${esc(o.name)}</option>`).join("")}<option value="__out">aus Team nehmen</option></select></li>`).join("");
  const pres = new Set(presentIds(s));
  const elsewhere = others.flatMap(x => x.players.map(pid => [pid, x])).sort((a, b) => byName(a[0], b[0]));
  const rest = playersSorted().filter(p => !pres.has(p.id) && p.active);
  let add = `<option value="">+ Spieler hinzufügen …</option>`;
  if (without.length) add += `<optgroup label="Da, noch ohne Team">${without.map(id => `<option value="${id}">${esc(pname(id))}</option>`).join("")}</optgroup>`;
  if (elsewhere.length) add += `<optgroup label="Aus anderem Team holen">${elsewhere.map(([id, x]) => `<option value="${id}">${esc(pname(id))} (${esc(x.name)})</option>`).join("")}</optgroup>`;
  if (rest.length) add += `<optgroup label="Weitere Spieler (werden als da markiert)">${rest.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</optgroup>`;
  const counter = (k, label, cls) => `<div class="cnt ${cls}" title="wird aus den Paarungen unten berechnet"><span>${label}</span><b>${t[k]}</b></div>`;
  return `<div class="tcard"><div class="row"><input class="tname" value="${esc(t.name)}" maxlength="40" data-chg="teamName" data-tid="${t.id}" data-fk="tn_${t.id}">
    <span class="note">${t.players.length}</span><button class="small danger" data-act="delTeam" data-tid="${t.id}" title="Team löschen">✕</button></div>
    <div class="score">${counter("wins", "Siege", "cw")}${counter("losses", "Niederl.", "cl")}<span class="rate" title="Siegquote">${g ? pct(t.wins / g) : ""}</span></div>
    ${t.players.length ? `<div class="note tprof" title="Ø = erwartete Siegquote aus der bisherigen Bilanz der Spieler">${(() => {
      const x = teamProfile(t.players); return `Ø ${pct(x.avg)}${x.w || x.m ? ` · ${x.w} w, ${x.m} m` : ""}${
        repeats.length ? ` · ${repeats.length} Paar${repeats.length === 1 ? "" : "e"} wie zuletzt` : ""}`; })()}</div>` : ""}
    <ul class="tplayers">${li || `<li class="note">noch leer</li>`}</ul><select data-chg="addToTeam" data-tid="${t.id}">${add}</select></div>`;
}

// ---- Auswertungen

function periodBar(extra = "") {
  const ys = [...(META.years || [])];
  if (/^\d{4}$/.test(period.key) && !ys.includes(period.key)) ys.unshift(period.key);
  const opts = [`<option value="all" ${period.key === "all" ? "selected" : ""}>Gesamt (alle Termine)</option>`,
    ...ys.map(y => `<option value="${y}" ${period.key === y ? "selected" : ""}>Jahr ${y}</option>`),
    `<option value="custom" ${period.key === "custom" ? "selected" : ""}>Eigener Zeitraum …</option>`];
  return `<div class="card filters"><label>Zeitraum <select data-chg="period">${opts.join("")}</select></label>
    ${period.key === "custom" ? `<label>von <input type="date" value="${period.von}" data-chg="von"></label>
      <label>bis <input type="date" value="${period.bis}" data-chg="bis"></label>` : ""}${extra}</div>`;
}

function sortRows(rows, s) {
  const val = r => Array.isArray(r[s.k]) ? r[s.k].join(" ") : r[s.k];
  rows.sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    const c = typeof x === "string" ? x.localeCompare(y, "de") : x - y;
    return c * s.d;
  });
}
function th(cols, sortState, table) {
  return cols.map(([k, label, numeric, title]) =>
    `<th class="s ${numeric ? "n" : ""} ${sortState.k === k ? "on" : ""}" data-act="sort" data-t="${table}" data-k="${k}" ${title ? `title="${esc(title)}"` : ""}>${label}${
      sortState.k === k ? (sortState.d < 0 ? " ▼" : " ▲") : ""}</th>`).join("");
}

function renderRang(v) {
  const extra = `<label>mind. <input type="number" min="1" value="${minSessions}" data-chg="minSessions"> Teilnahmen</label>
    <span class="spacer"></span><button data-act="csv">⬇ Als CSV (Excel)</button>`;
  if (!needStats()) { v.innerHTML = periodBar(extra) + `<div class="card note">lädt …</div>`; return; }
  const rows = stats.players.filter(r => r.sessions >= minSessions);
  sortRows(rows, rankSort);
  const maxRate = 1;
  const cols = [["name", "Name", 0], ["sessions", "Teiln.", 1, "Termine, an denen der Spieler in einem Team stand"],
    ["games", "Spiele", 1], ["wins", "Siege", 1], ["losses", "Niederl.", 1], ["rate", "Siegquote", 1, "Siege ÷ Spiele"],
    ["wins_per_session", "Ø Siege / Teiln.", 1, "Siege ÷ Teilnahmen"], ["losses_per_session", "Ø Niederl. / Teiln.", 1, "Niederlagen ÷ Teilnahmen"],
    ["games_per_session", "Ø Spiele / Teiln.", 1], ["last", "Zuletzt", 0]];
  const body = rows.map((r, i) => `<tr class="click ${r.active ? "" : "off"}" data-act="openPlayer" data-id="${r.id}">
    <td class="n">${i + 1}</td><td class="name">${esc(r.name)}${gTag(r)}</td><td class="n">${r.sessions}</td><td class="n">${r.games}</td>
    <td class="n w">${r.wins}</td><td class="n l">${r.losses}</td>
    <td class="n"><span class="bar" style="width:${Math.round((r.rate || 0) / maxRate * 50)}px"></span>${pct(r.rate)}</td>
    <td class="n"><b>${num(r.wins_per_session)}</b></td><td class="n">${num(r.losses_per_session)}</td><td class="n">${num(r.games_per_session, 1)}</td>
    <td>${r.last ? fmtDate(r.last) : ""}</td></tr>`).join("");
  v.innerHTML = periodBar(extra) + `<div class="card"><h3>Rangliste <small>${rows.length} Spieler · Spaltenkopf klicken zum Sortieren · Name klicken für Details</small></h3>
    ${rows.length ? `<div class="tablewrap"><table><thead><tr><th class="n">#</th>${th(cols, rankSort, "rank")}</tr></thead><tbody>${body}</tbody></table></div>`
      : `<p class="note">Im gewählten Zeitraum gibt es noch keine Teams mit Spielern.</p>`}
    <p class="note">Jeder Spieler bekommt die Siege und Niederlagen seines Teams. Weil nicht jeder zu jedem Termin kommt,
    sind die Werte <b>je Teilnahme</b> und die <b>Siegquote</b> fairer als die Summen.</p></div>`;
}

function renderKonst(v) {
  const popts = `<option value="">alle Spieler</option>` + playersSorted().map(p =>
    `<option value="${p.id}" ${pairPlayer === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("");
  const extra = `<label>mind. <input type="number" min="1" value="${minPairGames}" data-chg="minPairGames"> gemeinsame Spiele</label>
    <label>nur mit <select data-chg="pairPlayer">${popts}</select></label>`;
  if (!needStats()) { v.innerHTML = periodBar(extra) + `<div class="card note">lädt …</div>`; return; }
  const pairs = stats.pairs.filter(r => r.games >= minPairGames && (!pairPlayer || r.ids.includes(pairPlayer)));
  sortRows(pairs, pairSort);
  const shown = pairs.slice(0, 300);
  const cols = [["names", "Duo", 0], ["sessions", "Termine zus.", 1], ["games", "Spiele", 1], ["wins", "Siege", 1],
    ["losses", "Niederl.", 1], ["rate", "Siegquote", 1]];
  const duo = shown.map(r => `<tr><td class="name">${r.ids.map((id, k) => `<a href="#" data-act="openPlayer" data-id="${id}">${esc(r.names[k])}</a>`).join(" + ")}</td>
    <td class="n">${r.sessions}</td><td class="n">${r.games}</td><td class="n w">${r.wins}</td><td class="n l">${r.losses}</td>
    <td class="n"><span class="bar" style="width:${Math.round((r.rate || 0) * 50)}px"></span>${pct(r.rate)}</td></tr>`).join("");
  const teams = stats.teams.filter(r => !pairPlayer || r.ids.includes(pairPlayer)).slice(0, 100);
  const tbody = teams.map(r => `<tr><td class="name">${r.names.map(esc).join(", ")}</td><td class="n">${r.sessions}</td>
    <td class="n">${r.games}</td><td class="n w">${r.wins}</td><td class="n l">${r.losses}</td><td class="n">${pct(r.rate)}</td>
    <td class="note">${r.dates.slice(-4).map(d => fmtDate(d)).join(", ")}${r.dates.length > 4 ? " …" : ""}</td></tr>`).join("");
  v.innerHTML = periodBar(extra) + `<div class="card"><h3>Duos – wer gewinnt zusammen? <small>${pairs.length} Duos${pairs.length > shown.length ? `, die ersten ${shown.length} gezeigt` : ""}</small></h3>
    ${shown.length ? `<div class="tablewrap"><table><thead><tr>${th(cols, pairSort, "pair")}</tr></thead><tbody>${duo}</tbody></table></div>`
      : `<p class="note">Keine Duos mit mindestens ${minPairGames} gemeinsamen Spielen.</p>`}
    <p class="note">Duo = zwei Spieler im selben Team. Siegquote = Siege ÷ Spiele der Teams, in denen beide zusammen standen.</p></div>
    <div class="card"><h3>Komplette Teams <small>gleiche Besetzung · häufigste zuerst</small></h3>
    ${teams.length ? `<div class="tablewrap"><table><thead><tr><th>Team</th><th class="n">Termine</th><th class="n">Spiele</th><th class="n">Siege</th>
      <th class="n">Niederl.</th><th class="n">Siegquote</th><th>zuletzt</th></tr></thead><tbody>${tbody}</tbody></table></div>`
      : `<p class="note">Noch keine Teams im Zeitraum.</p>`}</div>`;
}

// ---- Spieler

function renderSpieler(v) {
  const cnt = {};
  D.sessions.forEach(s => s.teams.forEach(t => t.players.forEach(pid => { cnt[pid] = (cnt[pid] || 0) + 1; })));
  const rows = playersSorted().map(p => `<tr class="click ${p.id === curPlayer ? "sel" : ""} ${p.active ? "" : "off"}" data-act="openPlayer" data-id="${p.id}">
    <td class="name">${esc(p.name)}</td><td>${p.gender || ""}</td><td>${p.level === "normal" ? "" : p.level}</td>
    <td class="n">${cnt[p.id] || 0}</td><td>${p.active ? "" : "inaktiv"}</td></tr>`).join("");
  const p = player(curPlayer);
  v.innerHTML = periodBar() + `<div class="cols wide"><section class="card"><h3>Spieler <small>${D.players.length}</small></h3>
    ${newPlayerForm("list")}
    <details style="margin:6px 0 10px"><summary>Mehrere Spieler auf einmal einfügen</summary>
      <textarea id="bulk" rows="7" placeholder="Eine Zeile je Spieler, z. B.&#10;Anna (w)&#10;Ben (m)(stark)&#10;# Zeilen mit # werden ignoriert"></textarea>
      <div class="row"><button data-act="bulkAdd">Einfügen</button><span class="note">Eine Zeile je Spieler, optional (w)/(m) und (stark)/(schwach).
      Vorhandene Namen werden übersprungen. Wer zusammen spielen soll, beim Termin von Hand ins selbe Team schieben.</span></div></details>
    ${D.players.length ? `<div class="tablewrap"><table><thead><tr><th>Name</th><th>w/m</th><th>Einstufung</th><th class="n">Teilnahmen</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>` : `<p class="note">Noch keine Spieler.</p>`}</section>
    <section>${p ? playerDetail(p) : `<div class="card note">Links einen Spieler anklicken.</div>`}</section></div>`;
}

function playerDetail(p) {
  const st = META.strength ? META.strength[p.id] : null;
  let html = `<div class="card"><h3>${esc(p.name)} <small>interne Stärke ${pct(st)} (nur für Teamvorschläge)</small></h3>
    <div class="row"><label>Name <input value="${esc(p.name)}" maxlength="60" data-chg="pName" data-fk="pname"></label>
    <select data-chg="pGender"><option value="" ${!p.gender ? "selected" : ""}>w/m?</option><option value="w" ${p.gender === "w" ? "selected" : ""}>w</option><option value="m" ${p.gender === "m" ? "selected" : ""}>m</option></select>
    <select data-chg="pLevel" title="Startwert für Teamvorschläge – verliert an Gewicht, je mehr Ergebnisse da sind">
      ${["schwach", "normal", "stark"].map(l => `<option value="${l}" ${p.level === l ? "selected" : ""}>Einstufung: ${l}</option>`).join("")}</select>
    <label><input type="checkbox" data-chg="pActive" ${p.active ? "checked" : ""}> aktiv</label>
    <span class="spacer"></span><button class="danger" data-act="delPlayer">Löschen</button></div>
    <input style="width:100%" value="${esc(p.note)}" maxlength="200" data-chg="pNote" data-fk="pnote" placeholder="Notiz (optional)">
    <p class="note">Inaktive Spieler bleiben in der Statistik, erscheinen aber nicht mehr in der Anwesenheitsliste.</p></div>`;
  const okS = needStats(), okD = needDetail(p.id);
  if (!okS || !okD) return html + `<div class="card note">lädt …</div>`;
  const r = stats.players.find(x => x.id === p.id);
  html += `<div class="card"><h3>Bilanz <small>${period.key === "all" ? "alle Termine" : period.key === "custom" ? "eigener Zeitraum" : "Jahr " + period.key}</small></h3>
    ${r ? `<div class="row"><span><b>${r.sessions}</b> Teilnahmen</span> · <span><b>${r.games}</b> Spiele</span> ·
      <span class="w">${r.wins} Siege</span> · <span class="l">${r.losses} Niederlagen</span> · <span>Siegquote <b>${pct(r.rate)}</b></span> ·
      <span>Ø <b>${num(r.wins_per_session)}</b> Siege / ${num(r.losses_per_session)} Niederl. je Teilnahme</span></div>`
      : `<p class="note">Im Zeitraum nicht in einem Team.</p>`}</div>`;
  if (detail.history.length) {
    html += `<div class="card"><h3>Termine</h3><div class="tablewrap"><table><thead><tr><th>Datum</th><th>Team</th><th>Mitspieler</th>
      <th class="n">Siege</th><th class="n">Niederl.</th></tr></thead><tbody>${detail.history.map(h => `<tr class="click" data-act="gotoSession" data-id="${h.session}">
      <td>${fmtDate(h.date)}</td><td>${h.team ? esc(h.team) : `<span class="note">da, ohne Team</span>`}</td><td class="name">${h.mates.map(esc).join(", ")}</td>
      <td class="n w">${h.wins}</td><td class="n l">${h.losses}</td></tr>`).join("")}</tbody></table></div></div>`;
  }
  if (detail.partners.length) {
    html += `<div class="card"><h3>Mitspieler <small>wie oft zusammen im Team und mit welcher Bilanz</small></h3><div class="tablewrap"><table>
      <thead><tr><th>Mitspieler</th><th class="n">Termine zus.</th><th class="n">Spiele</th><th class="n">Siege</th><th class="n">Niederl.</th><th class="n">Siegquote</th></tr></thead>
      <tbody>${detail.partners.slice(0, 40).map(m => `<tr class="click" data-act="openPlayer" data-id="${m.id}"><td class="name">${esc(m.name)}</td>
      <td class="n">${m.sessions}</td><td class="n">${m.games}</td><td class="n w">${m.wins}</td><td class="n l">${m.losses}</td><td class="n">${pct(m.rate)}</td></tr>`).join("")}
      </tbody></table></div></div>`;
  }
  return html;
}

function marks(text) {   // Name und Markierungen (w)/(m), (stark)/(schwach)/(normal) eines Textstücks
  let gender = "", level = "";
  const name = cleanName(text.replace(/\(([^)]*)\)/g, (_, t) => {
    t = t.trim().toLowerCase();
    if (t === "w" || t === "m") gender = t; else if (t === "stark" || t === "schwach" || t === "normal") level = t;
    return " ";
  }));
  return {name, gender, level};
}

// Spielerliste: eine Zeile je Spieler, z. B. „Anna (w)“ oder „Ben (m) (stark)“. OpenGym kennt keine Duos –
// wer zusammen spielen soll, wird beim Termin von Hand ins selbe Team geschoben. Steht trotzdem eine
// Duo-Zeile aus der spieler.txt des Schleifchenturniers drin („Name: A + B“), werden beide als
// einzelne Spieler übernommen, jeweils mit den Markierungen hinter ihrem Namen.
function parseBulk(text) {
  const out = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.replace(/#.*/, "").trim();
    if (!line) continue;
    const m = line.match(/^([^:+&]+):(.*)$/);
    for (const p of (m ? m[2] : line).split(/\s*(?:\+|&|,|\sund\s)\s*/).map(marks))
      if (p.name) out.push({name: p.name.slice(0, 60), gender: p.gender, level: p.level || "normal"});
  }
  return out;
}

// --------------------------------------------------------------------------- Aktionen

function cur() { return session(curSession); }

const ACT = {
  view(el) { view = el.dataset.v; localStorage.setItem("og_view", view); $("#msg").hidden = true; render(); window.scrollTo(0, 0); },
  undo() { undoRedo("undo"); },
  redo() { undoRedo("redo"); },
  async quit() {
    if (!await ask("OpenGym-Ranking beenden? Alles ist gespeichert.", "Beenden")) return;
    await waitIdle();
    try { await api("/api/quit", {}); } catch (e) { /* schon beendet */ }
    document.body.innerHTML = `<div class="card" style="margin:40px auto;max-width:520px"><h3>Beendet</h3>
      <p>Alle Daten sind gespeichert. Dieses Fenster kann geschlossen werden.</p>
      <p class="note">Neu starten: „OpenGym starten.bat“ doppelklicken.</p></div>`;
  },

  async newSession() {
    const date = $("#newDate").value;
    if (!date) { showMsg("Bitte ein Datum wählen.", true); return; }
    const same = D.sessions.find(s => s.date === date);
    if (same && !await ask(`Am ${fmtDate(date)} gibt es schon einen Termin. Trotzdem einen zweiten anlegen?`, "Zweiten anlegen")) {
      curSession = same.id; render(); return;
    }
    const id = uid("s");
    commit(`Termin ${fmtDate(date)} angelegt`, d => d.sessions.push({id, date, fields: d.settings.fields || 2, present: [], teams: [], matches: [], note: ""}));
    curSession = id; localStorage.setItem("og_session", id); prop = null; render();
  },
  openSession(el) { curSession = el.dataset.id; localStorage.setItem("og_session", curSession); render(); },
  gotoSession(el) { curSession = el.dataset.id; localStorage.setItem("og_session", curSession); view = "termine"; localStorage.setItem("og_view", view); render(); window.scrollTo(0, 0); },
  sessFields(el) {
    const f = +el.dataset.v;
    commit(`Felder: ${f}`, d => { cur().fields = f; d.settings.fields = f; });
  },
  async delSession() {
    const s = cur();
    const res = s.teams.some(t => t.wins || t.losses);
    if (!await ask(`Termin am ${fmtDate(s.date)} löschen?${res ? "\nDie eingetragenen Ergebnisse fallen damit aus der Statistik." : ""}\n(Rückgängig ist möglich.)`, "Löschen")) return;
    const id = s.id;
    commit(`Termin ${fmtDate(s.date)} gelöscht`, d => { d.sessions = d.sessions.filter(x => x.id !== id); });
    curSession = D.sessions.length ? D.sessions[D.sessions.length - 1].id : null; render();
  },

  async togglePresent(el) {
    const id = el.dataset.id, s = cur();
    const t = teamOf(s, id);
    if (t) {
      if (!await ask(`${pname(id)} steht in „${t.name}“. Aus dem Team nehmen und als nicht da markieren?`, "Ja, entfernen")) return;
      commit(`${pname(id)} nicht da`, () => {
        const s2 = cur();
        s2.teams.forEach(x => { x.players = x.players.filter(p => p !== id); });
        s2.present = s2.present.filter(p => p !== id);
      });
    } else if (s.present.includes(id)) {
      commit(`${pname(id)} nicht da`, () => { cur().present = cur().present.filter(p => p !== id); });
    } else {
      commit(`${pname(id)} da`, () => { cur().present.push(id); });
    }
  },
  presentPrev() {
    const prev = previousSession(cur());
    if (!prev) return;
    const ids = presentIds(prev).filter(id => player(id));
    commit("Anwesenheit wie letztes Mal", () => { const s = cur(); s.present = [...new Set([...s.present, ...ids])]; });
    showMsg(`${ids.length} Spieler vom ${fmtDate(prev.date)} übernommen – wer heute fehlt, einfach abwählen.`);
  },
  presentNone() {
    commit("Anwesenheit geleert", () => { const s = cur(); const inTeam = new Set(s.teams.flatMap(t => t.players)); s.present = s.present.filter(id => inTeam.has(id)); });
    if (cur().teams.some(t => t.players.length)) showMsg("Spieler, die schon in einem Team stehen, bleiben ausgewählt.");
  },
  toggleNewPlayer() { newPlayerOpen = !newPlayerOpen; render(); if (newPlayerOpen) $("#npName_here").focus(); },
  addPlayer(el) {
    const where = el.dataset.where;
    const name = cleanName($(`#npName_${where}`).value).slice(0, 60);
    const gender = $(`#npG_${where}`).value, level = $(`#npL_${where}`).value;
    if (!name) { showMsg("Bitte einen Namen eingeben.", true); return; }
    const existing = D.players.find(p => key(p.name) === key(name));
    if (existing) {
      if (where === "here" && cur() && !presentIds(cur()).includes(existing.id)) {
        commit(`${existing.name} da`, () => { cur().present.push(existing.id); if (!existing.active) existing.active = true; });
        showMsg(`${existing.name} gibt es schon – als da markiert.`);
      } else showMsg(`„${existing.name}“ gibt es schon. Gleichnamige bitte unterscheiden (z. B. „Tobias K.“).`, true);
      return;
    }
    const id = uid("p");
    commit(`Spieler ${name} angelegt`, d => {
      d.players.push({id, name, gender, level, active: true, note: ""});
      if (where === "here" && cur()) cur().present.push(id);
    });
    if (where === "list") { curPlayer = id; localStorage.setItem("og_player", id); render(); }
    const inp = $(`#npName_${where}`);
    if (inp) { inp.value = ""; inp.focus(); }
  },
  bulkAdd() {
    const list = parseBulk($("#bulk").value);
    if (!list.length) { showMsg("Keine Namen gefunden.", true); return; }
    const known = new Set(D.players.map(p => key(p.name)));
    const fresh = [];
    list.forEach(p => { if (!known.has(key(p.name))) { known.add(key(p.name)); fresh.push({id: uid("p"), ...p, active: true, note: ""}); } });
    if (fresh.length) commit(`${fresh.length} Spieler eingefügt`, d => d.players.push(...fresh));
    showMsg(`${fresh.length} neue Spieler eingefügt${list.length - fresh.length ? `, ${list.length - fresh.length} gab es schon` : ""}.`);
  },
  openPlayer(el, ev) {
    if (ev) ev.preventDefault();
    curPlayer = el.dataset.id; localStorage.setItem("og_player", curPlayer);
    detail = null;
    view = "spieler"; localStorage.setItem("og_view", view); render();
  },
  async delPlayer() {
    const p = player(curPlayer);
    const n = D.sessions.filter(s => presentIds(s).includes(p.id)).length;
    const text = n ? `${p.name} war an ${n} Termin(en) dabei. Löschen nimmt ${p.name} aus allen Teams und Anwesenheitslisten – die Bilanzen der anderen bleiben.\n\nMeist besser: „aktiv“ abhaken.`
                   : `${p.name} löschen?`;
    if (!await ask(text, "Löschen")) return;
    const id = p.id;
    commit(`Spieler ${p.name} gelöscht`, d => {
      d.players = d.players.filter(x => x.id !== id);
      d.sessions.forEach(s => { s.present = s.present.filter(x => x !== id); s.teams.forEach(t => { t.players = t.players.filter(x => x !== id); }); });
    });
    curPlayer = null; render();
  },

  propMode(el) { propMode = el.dataset.v; render(); },
  async propose(el) {
    const s = cur();
    el.disabled = true; el.textContent = "berechnet …";   // die Speicheranzeige oben bleibt unberührt
    try {
      const res = await api("/api/propose", {players: presentIds(s), fields: s.fields, teams: propTeams || null,
        mode: propMode, session: s.id, seed: Math.floor(Math.random() * 1e9)});
      prop = {session: s.id, sig: sig(s), res};
    } catch (e) { showMsg(e.message, true); }
    render();
  },
  async takeProposal(el) {
    const p = prop.res.proposals[+el.dataset.i];
    const s = cur();
    if (s.teams.some(t => t.players.length || t.wins || t.losses)) {
      const res = s.teams.some(t => t.wins || t.losses);
      if (!await ask(`Die bisherigen Teams dieses Termins${res ? " samt eingetragenen Siegen und Niederlagen" : ""} werden ersetzt.`, "Ersetzen")) return;
    }
    commit("Teamvorschlag übernommen", d => {
      const s2 = cur();
      s2.teams = p.teams.map((t, k) => ({id: uid("t"), name: `Team ${k + 1}`, players: t.players.filter(id => player(id)), wins: 0, losses: 0}));
      s2.matches = [];
      s2.present = [...new Set([...s2.present, ...s2.teams.flatMap(t => t.players)])];
      if (propMode) d.settings.mode = propMode;
    });
    showMsg("Teams übernommen – unten anpassen und Siege/Niederlagen eintragen.");
    const card = $(".tgrid"); if (card) card.scrollIntoView({behavior: "smooth", block: "start"});
  },
  addTeam() {   // immer so viele, dass die Teamzahl gerade ist (meist 2 auf einmal)
    const s = cur();
    const names = [];
    let n = s.teams.length + 1;
    const want = s.teams.length % 2 ? 1 : 2;
    while (names.length < want) { if (!s.teams.some(t => t.name === `Team ${n}`)) names.push(`Team ${n}`); n++; }
    commit(`${names.join(" und ")} angelegt`, () => names.forEach(name => cur().teams.push({id: uid("t"), name, players: [], wins: 0, losses: 0})));
  },
  async delTeam(el) {
    const t = cur().teams.find(x => x.id === el.dataset.tid);
    if ((t.players.length || t.wins || t.losses) && !await ask(`„${t.name}“ löschen? Die Spieler bleiben als „da“ markiert.${
      t.wins || t.losses ? "\nDie Ergebnisse gegen dieses Team fallen weg – auch bei den Gegnern." : ""}`, "Löschen")) return;
    commit(`${t.name} gelöscht`, () => {
      const s = cur();
      s.present = [...new Set([...s.present, ...t.players])];
      s.teams = s.teams.filter(x => x.id !== t.id);
      derive(s);
    });
  },
  async resetScores() {
    if (!await ask("Alle Siege und Niederlagen dieses Termins auf 0 setzen?", "Auf 0 setzen")) return;
    commit("Ergebnisse auf 0", () => { const s = cur(); s.matches = []; derive(s); });
  },
  hit(el) {     // data-a schlägt data-b
    const {a, b} = el.dataset, s = cur();
    const na = s.teams.find(t => t.id === a).name, nb = s.teams.find(t => t.id === b).name;
    commit(`Spiel: ${na} schlägt ${nb}`, () => addWin(cur(), a, b, 1));
    const [x, y] = matchScore(cur(), a, b);
    showMsg(`Eingetragen: ${na} schlägt ${nb} (Paarung jetzt ${x}:${y}).`);
  },
  unhit(el) {   // einen Sieg von data-a gegen data-b zurücknehmen
    const {a, b} = el.dataset, s = cur();
    const na = s.teams.find(t => t.id === a).name, nb = s.teams.find(t => t.id === b).name;
    commit(`Sieg ${na} gegen ${nb} zurückgenommen`, () => addWin(cur(), a, b, -1));
  },
  sort(el) {
    const st = el.dataset.t === "rank" ? rankSort : pairSort;
    const k = el.dataset.k;
    if (st.k === k) st.d = -st.d; else { st.k = k; st.d = (k === "name" || k === "names") ? 1 : -1; }
    render();
  },
  csv() { download(`/api/rangliste.csv?von=${encodeURIComponent(period.von)}&bis=${encodeURIComponent(period.bis)}`); },
  async exportData() { await waitIdle(); download("/api/export.json"); },
  importPick() { const f = $("#importFile"); f.value = ""; f.click(); },
};

function download(path) {   // PC: Datei kommt vom Server; Handy: lokal.js erzeugt sie im Browser
  if (LOKAL) {
    try { LOKAL.download(path); api("/api/data").then(applyMeta); }   // Fußzeile: „zuletzt gesichert …“
    catch (e) { showMsg(e.message, true); }
  }
  else location.href = path;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitIdle() { for (let i = 0; i < 100 && (dirty || saving); i++) await sleep(50); }

// ---- Hinweis nach dem Verschieben (wie der Tausch-Hinweis im Schleifchenturnier): nur was die Änderung
//      schlechter gemacht hat. Stärke = erwartete Siegquote aus der bisherigen Bilanz (META.strength).
function teamProfile(players) {
  const st = META.strength || {};
  let w = 0, m = 0, sum = 0;
  players.forEach(id => { const p = player(id); if (p && p.gender === "w") w++; if (p && p.gender === "m") m++; sum += st[id] ?? 0.5; });
  return {p: players.length, w, m, avg: players.length ? sum / players.length : null};
}
function balanceWarnings(oldTeams, newTeams) {
  const all = teamProfile(newTeams.flatMap(t => t.players));
  if (!all.p) return [];
  const ws = all.w / all.p, ms = all.m / all.p;
  const dev = x => Math.max(Math.abs(x.w - ws * x.p), Math.abs(x.m - ms * x.p));
  const O = oldTeams.map(t => teamProfile(t.players)), N = newTeams.map(t => teamProfile(t.players));
  const out = [];
  N.forEach((x, i) => {
    if (dev(x) > 1 + 1e-9 && dev(x) > dev(O[i]) + 1e-9)
      out.push(`${newTeams[i].name}: ${x.w} Frauen und ${x.m} Männer – ausgewogen wären etwa ${num(ws * x.p, 1)} Frauen`);
  });
  const spread = P => { const a = P.filter(x => x.p).map(x => x.avg); return a.length > 1 ? Math.max(...a) - Math.min(...a) : 0; };
  if (spread(N) >= 0.10 - 1e-9 && spread(N) > spread(O) + 1e-9) {
    const idx = N.map((x, i) => i).filter(i => N[i].p);
    const hi = idx.reduce((a, b) => N[b].avg > N[a].avg ? b : a), lo = idx.reduce((a, b) => N[b].avg < N[a].avg ? b : a);
    out.push(`${newTeams[hi].name} ist jetzt deutlich stärker als ${newTeams[lo].name} (Ø ${pct(N[hi].avg)} gegen ${pct(N[lo].avg)} erwartete Siegquote)`);
  }
  const size = P => { const a = P.filter(x => x.p).map(x => x.p); return a.length > 1 ? Math.max(...a) - Math.min(...a) : 0; };
  if (size(N) >= 2 && size(N) > size(O)) out.push(`Die Teams sind jetzt ungleich groß (${N.map(x => x.p).join(" / ")} Spieler)`);
  return out;
}
async function checkMove(before, label) {
  const warn = balanceWarnings(before, cur().teams);
  if (!warn.length) return;
  await waitIdle();
  if (await ask(`${label}.\n\nAchtung:\n• ${warn.join("\n• ")}\n\nSo lassen?`, "Zurücknehmen", "So lassen") && META.undo === label)
    undoRedo("undo");
}

const CHG = {
  sessDate(el) {
    if (!el.value) { render(); return; }
    commit(`Datum ${fmtDate(el.value)}`, () => { cur().date = el.value; });
  },
  sessNote(el) { commit("Notiz", () => { cur().note = el.value.trim(); }); },
  showInactive(el) { showInactive = el.checked; render(); },
  propTeams(el) { propTeams = +el.value; render(); },
  teamName(el) {
    const name = cleanName(el.value).slice(0, 40);
    if (!name) { render(); return; }
    commit(`Teamname ${name}`, () => { cur().teams.find(t => t.id === el.dataset.tid).name = name; });
  },
  movePlayer(el) {
    const {pid, tid} = el.dataset, to = el.value;
    if (!to) return;
    const before = JSON.parse(JSON.stringify(cur().teams));
    const label = to === "__out" ? `${pname(pid)} aus Team` : `${pname(pid)} → ${cur().teams.find(t => t.id === to).name}`;
    commit(label, () => {
      const s = cur();
      s.teams.find(t => t.id === tid).players = s.teams.find(t => t.id === tid).players.filter(p => p !== pid);
      if (to !== "__out") s.teams.find(t => t.id === to).players.push(pid);
      if (!s.present.includes(pid)) s.present.push(pid);
    });
    if (to !== "__out") checkMove(before, label);
  },
  addToTeam(el) {
    const pid = el.value, tid = el.dataset.tid;
    if (!pid) return;
    const from = teamOf(cur(), pid);
    const before = JSON.parse(JSON.stringify(cur().teams));
    const label = `${pname(pid)} → ${cur().teams.find(t => t.id === tid).name}`;
    commit(label, () => {
      const s = cur();
      s.teams.forEach(t => { t.players = t.players.filter(p => p !== pid); });
      s.teams.find(t => t.id === tid).players.push(pid);
      if (!s.present.includes(pid)) s.present.push(pid);
    });
    if (from) checkMove(before, label);   // nur beim Holen aus einem anderen Team (nicht beim Aufbauen der Teams)
  },
  async importFile(el) {
    const file = el.files && el.files[0];
    if (!file) return;
    if (file.size > 1800000) { showMsg("Die Datei ist zu groß für eine OpenGym-Datei.", true); return; }
    let text, info = "";
    try {
      text = await file.text();
      const j = JSON.parse(text.replace(/^\ufeff/, ""));
      info = ` Sie enthält ${(j.sessions || []).length} Termine und ${(j.players || []).length} Spieler.`;
    } catch (e) { showMsg("Die Datei ist keine gespeicherte OpenGym-Datei (kein gültiges JSON).", true); return; }
    if (!await ask(`Daten aus „${file.name}“ laden?${info}\n\nDer aktuelle Stand (${D.sessions.length} Termine, ${D.players.length} Spieler) wird ERSETZT. ` +
                   `Er wird vorher ${LOKAL ? "auf dem Handy" : "in daten/sicherungen/"} gesichert und lässt sich mit ↶ Rückgängig zurückholen.`, "Laden")) return;
    await waitIdle();
    try {
      const j = await api("/api/import", {name: file.name, text});
      D = j.data; applyMeta(j); prop = null;
      if (!session(curSession)) curSession = D.sessions.length ? D.sessions[D.sessions.length - 1].id : null;
      render(); showMsg(j.message, false, true); setStatus("✓ gespeichert");
    } catch (e) { showMsg(e.message, true, true); }
  },
  period(el) {
    const k = el.value;
    if (k === "all") period = {key: k, von: "", bis: ""};
    else if (k === "custom") period = {key: k, von: period.von || `${new Date().getFullYear()}-01-01`, bis: period.bis || today()};
    else period = {key: k, von: `${k}-01-01`, bis: `${k}-12-31`};
    render();
  },
  von(el) { period.von = el.value; render(); },
  bis(el) { period.bis = el.value; render(); },
  minSessions(el) { minSessions = Math.max(1, +el.value || 1); render(); },
  minPairGames(el) { minPairGames = Math.max(1, +el.value || 1); render(); },
  pairPlayer(el) { pairPlayer = el.value; render(); },
  pName(el) {
    const p = player(curPlayer), name = cleanName(el.value).slice(0, 60);
    if (!name || name === p.name) { render(); return; }
    if (D.players.some(x => x.id !== p.id && key(x.name) === key(name))) { showMsg(`„${name}“ gibt es schon.`, true); render(); return; }
    commit(`${p.name} → ${name}`, () => { player(curPlayer).name = name; });
  },
  pGender(el) { commit("w/m geändert", () => { player(curPlayer).gender = el.value; }); },
  pLevel(el) { commit("Einstufung geändert", () => { player(curPlayer).level = el.value; }); },
  pActive(el) { commit(el.checked ? "aktiv" : "inaktiv", () => { player(curPlayer).active = el.checked; }); },
  pNote(el) { commit("Notiz", () => { player(curPlayer).note = el.value.trim(); }); },
};

// --------------------------------------------------------------------------- Ereignisse

document.addEventListener("click", ev => {
  const el = ev.target.closest("[data-act]");
  if (!el || el.disabled) return;
  const fn = ACT[el.dataset.act];
  if (fn) fn(el, ev);
});
document.addEventListener("change", ev => {
  const el = ev.target.closest("[data-chg]");
  if (el && CHG[el.dataset.chg]) CHG[el.dataset.chg](el);
});
document.addEventListener("input", ev => {
  if (ev.target.id !== "pfilter") return;
  const q = key(ev.target.value);
  $$("#chips .chip").forEach(c => { c.hidden = q && !c.dataset.name.includes(q); });
});
document.addEventListener("keydown", ev => {
  const t = ev.target;
  if (ev.key === "Enter" && t.id === "pfilter") {
    ev.preventDefault();
    const vis = $$("#chips .chip").filter(c => !c.hidden);
    if (t.value && vis.length === 1) { t.value = ""; ACT.togglePresent(vis[0]); }
    else if (vis.length > 1) showMsg(`${vis.length} Treffer – bitte genauer tippen.`);
    else if (t.value) { newPlayerOpen = true; const name = t.value; t.value = ""; render(); $("#npName_here").value = name; $("#npName_here").focus(); }
    return;
  }
  if (ev.key === "Enter" && t.dataset && t.dataset.enter) { ev.preventDefault(); ACT[t.dataset.enter](t); return; }
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
  if ((ev.ctrlKey || ev.metaKey) && !typing) {
    if (ev.key === "z" && !ev.shiftKey) { ev.preventDefault(); undoRedo("undo"); }
    else if (ev.key === "y" || (ev.key === "z" && ev.shiftKey) || ev.key === "Z") { ev.preventDefault(); undoRedo("redo"); }
  }
});
window.addEventListener("beforeunload", ev => { if (dirty || saving) { ev.preventDefault(); ev.returnValue = ""; } });

load();
