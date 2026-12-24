"use strict";
/* OpenGym-Ranking – Handy-Version: ersetzt den Python-Server.

   app.js (dieselbe Datei wie am PC) stellt ihre Anfragen (/api/data, /api/save, …) hier statt an den
   Server. Gespeichert wird im Speicher des Browsers (localStorage) auf dem Handy.

   Gegenstück zu:  ranking/daten.py      → Abschnitt „Daten“      (prüfen, speichern, Sicherungen, Rückgängig)
                   ranking/statistik.py  → Abschnitt „Statistik“
                   ranking/vorschlag.py  → Abschnitt „Vorschläge“
                   ranking/server.py     → Abschnitt „Anfragen“
   Wer dort etwas an der Rechnung ändert, muss es hier nachziehen. Die Einstellungen (KONFIG) erzeugt
   handy_bauen.py aus ranking/konfig.py – die stehen also nur an einer Stelle. */

window.OG_LOKAL = (() => {
  const K = window.KONFIG;
  const KEY_DATA = "og_daten";                 // der Datenstand (JSON)
  const KEY_BACKUP = "og_sicherung_";          // + Zeitstempel_Grund
  const KEY_EXPORT = "og_letzte_dateisicherung";   // {date, text} beim letzten „Daten als Datei speichern“
  const BACKUPS_KEEP = 10;                     // auf dem Handy weniger als am PC (Speicherplatz)
  const EXPORT_REMIND_DAYS = 14;
  const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const BOOT_ID = Math.random().toString(16).slice(2, 8);

  class UserError extends Error {}

  const lz = {data: null, text: null, rev: 0, undo: [], redo: [], notice: null, lastBackupDay: null};

  // ------------------------------------------------------------------ Hilfen

  const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const get = (o, k, dflt) => has(o, k) ? o[k] : dflt;       // wie dict.get in Python
  const clone = x => JSON.parse(JSON.stringify(x));
  const round = (x, n) => Math.round(x * 10 ** n) / 10 ** n;
  const pad = n => String(n).padStart(2, "0");
  function today() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  function stamp() {
    const d = new Date();
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  }
  function nameKey(name) {   // wie konfig.name_key (casefold: ß → ss)
    return name.normalize("NFC").toLowerCase().replace(/ß/g, "ss").split(/\s+/).filter(Boolean).join(" ");
  }
  const len = s => [...s].length;   // Zeichen wie in Python (nicht UTF-16-Einheiten)

  // ------------------------------------------------------------------ Daten (ranking/daten.py)

  function emptyData() {
    return {version: K.DATA_VERSION, settings: {fields: 2, mode: K.DEFAULT_MODE}, players: [], sessions: []};
  }
  function text(value, limit, what) {
    if (value == null) return "";
    if (typeof value !== "string") throw new UserError(`${what}: Text erwartet.`);
    value = limit <= 80 ? value.split(/\s+/).filter(Boolean).join(" ") : value.trim();
    if (len(value) > limit) throw new UserError(`${what} ist zu lang (höchstens ${limit} Zeichen).`);
    return value;
  }
  function int(value, lo, hi, what) {
    if (typeof value !== "number" || !Number.isInteger(value)) throw new UserError(`${what}: ganze Zahl erwartet.`);
    if (value < lo || value > hi) throw new UserError(`${what} muss zwischen ${lo} und ${hi} liegen.`);
    return value;
  }
  function id(value, what) {
    if (typeof value !== "string" || !ID_RE.test(value)) throw new UserError(`Ungültige Kennung bei ${what} – bitte Seite neu laden.`);
    return value;
  }
  function list(value, what) {
    if (!value) return [];
    if (!Array.isArray(value)) throw new UserError(`Ungültige ${what}.`);
    return value;
  }
  function validDate(s) {
    const [y, m, d] = s.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return y >= 1 && dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  function matches(s, teams) {   // wie daten._matches
    const tids = teams.map(t => t.id);
    let raw = s.matches;
    if (raw == null) {
      raw = teams.length === 2 && (teams[0].wins || teams[1].wins)
        ? [{a: tids[0], b: tids[1], wa: teams[0].wins, wb: teams[1].wins}] : [];
    }
    if (!Array.isArray(raw)) throw new UserError("Ungültige Ergebnisse – bitte Seite neu laden.");
    const out = new Map();
    for (const m of raw) {
      if (!m || typeof m !== "object" || Array.isArray(m)) throw new UserError("Ungültiges Ergebnis – bitte Seite neu laden.");
      const a = m.a, b = m.b;
      if (!tids.includes(a) || !tids.includes(b) || a === b) continue;   // Team gelöscht o. Ä.
      let wa = int(get(m, "wa", 0), 0, 99, "Siege einer Paarung");
      let wb = int(get(m, "wb", 0), 0, 99, "Siege einer Paarung");
      const key = [a, b].sort().join("|");
      if (out.has(key)) {
        const prev = out.get(key);
        if (prev.a !== a) [wa, wb] = [wb, wa];
        prev.wa = Math.min(99, prev.wa + wa);
        prev.wb = Math.min(99, prev.wb + wb);
      } else out.set(key, {a, b, wa, wb});
    }
    const order = Object.fromEntries(tids.map((t, i) => [t, i]));
    const pos = m => [order[m.a], order[m.b]].sort((x, y) => x - y);
    return [...out.values()].filter(m => m.wa || m.wb)
      .sort((x, y) => pos(x)[0] - pos(y)[0] || pos(x)[1] - pos(y)[1]);
  }

  function normalize(data) {   // wie daten.normalize
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new UserError("Ungültiger Datenstand.");
    const out = emptyData();
    const settings = data.settings || {};
    if (typeof settings === "object" && !Array.isArray(settings)) {
      try { out.settings.fields = int(get(settings, "fields", 2), 1, K.MAX_FIELDS, "Felder"); } catch (e) { /* Standard */ }
      if (has(K.MODES, settings.mode)) out.settings.mode = settings.mode;
    }
    const players = [], ids = new Set(), names = new Set();
    for (const p of list(data.players, "Spielerliste")) {
      if (!p || typeof p !== "object" || Array.isArray(p)) throw new UserError("Ungültiger Spielereintrag.");
      const pid = id(p.id, "Spieler");
      const name = text(p.name, 60, "Spielername");
      if (!name) throw new UserError("Ein Spieler hat keinen Namen.");
      const key = nameKey(name);
      if (names.has(key)) throw new UserError(`Den Namen „${name}“ gibt es doppelt – bitte unterscheidbar machen (z. B. „Tobias K.“ und „Tobias M.“).`);
      if (ids.has(pid)) throw new UserError("Doppelte Spieler-Kennung – bitte Seite neu laden.");
      const gender = p.gender || "", level = p.level || "normal";
      players.push({id: pid, name, gender: K.GENDERS.includes(gender) ? gender : "",
                    level: has(K.LEVEL_START, level) ? level : "normal",
                    active: get(p, "active", true) !== false, note: text(p.note, 200, "Notiz")});
      ids.add(pid); names.add(key);
    }
    out.players = players.sort((a, b) => cmp(nameKey(a.name), nameKey(b.name)));

    const sessions = [], sids = new Set();
    for (const s of list(data.sessions, "Terminliste")) {
      if (!s || typeof s !== "object" || Array.isArray(s)) throw new UserError("Ungültiger Termin.");
      const sid = id(s.id, "Termin");
      if (sids.has(sid)) throw new UserError("Doppelte Termin-Kennung – bitte Seite neu laden.");
      sids.add(sid);
      const date = s.date;
      if (typeof date !== "string" || !DATE_RE.test(date)) throw new UserError("Jeder Termin braucht ein Datum.");
      if (!validDate(date)) throw new UserError(`Ungültiges Datum: ${date}`);
      const present = [];
      for (const pid of list(s.present, "Anwesenheit")) if (ids.has(pid) && !present.includes(pid)) present.push(pid);
      const teams = [], used = {}, tids = new Set();
      for (const t of list(s.teams, "Teamliste")) {
        if (!t || typeof t !== "object" || Array.isArray(t)) throw new UserError("Ungültiges Team.");
        const tid = id(t.id, "Team");
        if (tids.has(tid)) throw new UserError("Doppelte Team-Kennung – bitte Seite neu laden.");
        tids.add(tid);
        const tname = text(t.name, 40, "Teamname") || `Team ${teams.length + 1}`;
        const members = [];
        for (const pid of list(t.players, "Spielerliste eines Teams")) {
          if (!ids.has(pid) || members.includes(pid)) continue;
          if (has(used, pid)) {
            const pname = players.find(p => p.id === pid).name;
            throw new UserError(`${pname} steht am ${date} in zwei Teams (${used[pid]} und ${tname}).`);
          }
          used[pid] = tname;
          members.push(pid);
        }
        teams.push({id: tid, name: tname, players: members,
                    wins: int(get(t, "wins", 0), 0, 999, "Siege"), losses: int(get(t, "losses", 0), 0, 999, "Niederlagen")});
      }
      const ms = matches(s, teams);
      for (const t of teams) {   // Bilanz je Team immer aus den Paarungen
        t.wins = ms.reduce((n, m) => n + (m.a === t.id ? m.wa : m.b === t.id ? m.wb : 0), 0);
        t.losses = ms.reduce((n, m) => n + (m.a === t.id ? m.wb : m.b === t.id ? m.wa : 0), 0);
      }
      sessions.push({id: sid, date, fields: int(get(s, "fields", 2), 1, K.MAX_FIELDS, "Felder"),
                     present, teams, matches: ms, note: text(s.note, 1000, "Notiz")});
    }
    out.sessions = sessions.sort((a, b) => cmp(a.date, b.date) || cmp(a.id, b.id));
    return out;
  }

  const dump = data => JSON.stringify(data);
  const dumpFile = data => JSON.stringify(data, null, 1);   // Datei zum Herunterladen, wie am PC

  function store(key, value) {   // Speicher voll: älteste Sicherungen opfern, nie den Datenstand
    for (;;) {
      try { localStorage.setItem(key, value); return; }
      catch (e) {
        const old = backupKeys();
        if (key.startsWith(KEY_BACKUP) || !old.length)
          throw new UserError("Der Speicher der App ist voll – bitte unten „💾 Daten als Datei speichern“ und Hinweise in der Anleitung lesen.");
        localStorage.removeItem(old[0]);
      }
    }
  }
  function backupKeys() { return Object.keys(localStorage).filter(k => k.startsWith(KEY_BACKUP)).sort(); }

  function backup(reason) {   // aktuellen Stand als Sicherung ablegen (gleicher Stand wie die letzte: nichts tun)
    const cur = localStorage.getItem(KEY_DATA);
    if (cur == null) return null;
    const keys = backupKeys();
    if (keys.length && localStorage.getItem(keys[keys.length - 1]) === cur) return keys[keys.length - 1];
    const key = `${KEY_BACKUP}${stamp()}_${reason}`;
    try { store(key, cur); } catch (e) { return null; }   // ohne Sicherung weiterarbeiten statt blockieren
    for (const k of backupKeys().slice(0, -BACKUPS_KEEP)) localStorage.removeItem(k);
    return key;
  }

  function writeData(data) {
    const t = dump(data);
    store(KEY_DATA, t);
    lz.text = t;
  }

  function load() {   // wie daten.load
    lz.undo = []; lz.redo = [];
    const raw = localStorage.getItem(KEY_DATA);
    if (raw == null) { lz.data = emptyData(); lz.text = null; lz.rev++; return; }
    let data;
    try { data = normalize(JSON.parse(raw)); }
    catch (e) {
      const bad = `${KEY_BACKUP}${stamp()}_BESCHAEDIGT`;
      try { store(bad, raw); } catch (e2) { /* egal */ }
      data = null;
      for (const k of backupKeys().filter(k => !k.includes("BESCHAEDIGT")).reverse()) {
        try {
          data = normalize(JSON.parse(localStorage.getItem(k)));
          lz.notice = `Der gespeicherte Stand war beschädigt (${e.message}). Geladen wurde die Sicherung vom ${k.slice(KEY_BACKUP.length, KEY_BACKUP.length + 15)}.`;
          break;
        } catch (e3) { /* nächste versuchen */ }
      }
      if (!data) { data = emptyData(); lz.notice = "Der gespeicherte Stand war beschädigt und konnte nicht geladen werden."; }
      lz.data = data; writeData(data); lz.rev++;
      return;
    }
    lz.data = data; lz.text = raw; lz.rev++;
    if (lz.lastBackupDay === null) backup("start");
    lz.lastBackupDay = today();
  }

  // Ein zweites Fenster/Tab der App hat inzwischen gespeichert? Dann erst dessen Stand laden.
  function changedElsewhere() {
    const now = localStorage.getItem(KEY_DATA);
    return now !== null && now !== lz.text;
  }

  function save(data, label) {   // wie daten.save
    data = normalize(data);
    if (dump(data) === dump(lz.data)) return;
    if (lz.lastBackupDay !== today()) { backup("tag"); lz.lastBackupDay = today(); }
    const before = dump(lz.data);
    writeData(data);
    lz.undo.push([label, before]); lz.undo.splice(0, lz.undo.length - K.UNDO_STEPS);
    lz.redo = [];
    lz.data = data; lz.rev++;
  }

  function importText(txt, name) {   // wie daten.import_text
    if (typeof txt !== "string" || !txt.trim()) throw new UserError("Die Datei ist leer.");
    let raw;
    try { raw = JSON.parse(txt.replace(/^\ufeff/, "")); }
    catch (e) { throw new UserError("Die Datei ist keine gespeicherte OpenGym-Datei (kein gültiges JSON)."); }
    if (!raw || typeof raw !== "object" || !has(raw, "players") || !has(raw, "sessions"))
      throw new UserError("Die Datei ist keine gespeicherte OpenGym-Datei (Spieler und Termine fehlen).");
    const data = normalize(raw);
    if (dump(data) === dump(lz.data)) return `„${name}“ enthält genau den aktuellen Stand – nichts geändert.`;
    const kept = backup("vor_import");
    save(data, `Laden aus ${name}`.slice(0, 80));
    return `„${name}“ geladen: ${data.sessions.length} Termine, ${data.players.length} Spieler.` +
      (kept ? " Der vorige Stand ist auf dem Handy gesichert (↶ holt ihn zurück)." : "");
  }

  function step(src, dst) {   // wie daten._step
    if (!src.length) throw new UserError("Nichts mehr da, was sich zurücknehmen lässt.");
    const [label, txt] = src.pop();
    const data = normalize(JSON.parse(txt));
    const before = dump(lz.data);
    writeData(data);
    dst.push([label, before]);
    lz.data = data; lz.rev++;
    return label;
  }

  // ------------------------------------------------------------------ Statistik (ranking/statistik.py)

  const inRange = (s, von, bis) => (!von || s.date >= von) && (!bis || s.date <= bis);
  const years = data => [...new Set(data.sessions.map(s => s.date.slice(0, 4)))].sort().reverse();
  const rate = (w, g) => g ? round(w / g, 4) : null;
  const per = (v, n) => n ? round(v / n, 3) : null;
  const cmpList = (a, b) => { for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = cmp(a[i], b[i]); if (c) return c; } return a.length - b.length; };

  function strength(data, excludeSession = null) {
    const wins = {}, games = {};
    for (const s of data.sessions) {
      if (s.id === excludeSession) continue;
      for (const t of s.teams) for (const pid of t.players) {
        wins[pid] = (wins[pid] || 0) + t.wins;
        games[pid] = (games[pid] || 0) + t.wins + t.losses;
      }
    }
    const out = {};
    for (const p of data.players) {
      const start = get(K.LEVEL_START, p.level, 0.5);
      out[p.id] = round(((wins[p.id] || 0) + K.STRENGTH_PRIOR * start) / ((games[p.id] || 0) + K.STRENGTH_PRIOR), 4);
    }
    return out;
  }

  function playerStats(data, von, bis) {
    const acc = {};
    for (const s of data.sessions) {
      if (!inRange(s, von, bis)) continue;
      for (const t of s.teams) for (const pid of t.players) {
        const a = acc[pid] || (acc[pid] = {sessions: 0, wins: 0, losses: 0, last: ""});
        a.sessions++; a.wins += t.wins; a.losses += t.losses;
        if (s.date > a.last) a.last = s.date;
      }
    }
    const rows = [];
    for (const p of data.players) {
      const a = acc[p.id];
      if (!a) continue;
      const games = a.wins + a.losses;
      rows.push({id: p.id, name: p.name, gender: p.gender, active: p.active, sessions: a.sessions, games,
                 wins: a.wins, losses: a.losses, rate: rate(a.wins, games),
                 wins_per_session: per(a.wins, a.sessions), losses_per_session: per(a.losses, a.sessions),
                 games_per_session: per(games, a.sessions), last: a.last});
    }
    return rows.sort((x, y) => (y.wins_per_session || 0) - (x.wins_per_session || 0) || (y.rate || 0) - (x.rate || 0)
                               || y.sessions - x.sessions || cmp(x.name, y.name));
  }

  function pairStats(data, von, bis) {
    const names = Object.fromEntries(data.players.map(p => [p.id, p.name]));
    const acc = new Map();
    for (const s of data.sessions) {
      if (!inRange(s, von, bis)) continue;
      for (const t of s.teams) {
        const ps = [...t.players].sort((a, b) => cmp(names[a] || "", names[b] || ""));
        for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
          const key = ps[i] + "|" + ps[j];
          const r = acc.get(key) || {ids: [ps[i], ps[j]], sessions: 0, wins: 0, losses: 0};
          r.sessions++; r.wins += t.wins; r.losses += t.losses;
          acc.set(key, r);
        }
      }
    }
    return [...acc.values()].map(r => {
      const games = r.wins + r.losses;
      return {ids: r.ids, names: r.ids.map(i => names[i] || "?"), sessions: r.sessions, wins: r.wins, losses: r.losses,
              games, rate: rate(r.wins, games)};
    }).sort((x, y) => (y.rate || 0) - (x.rate || 0) || y.games - x.games || cmpList(x.names, y.names));
  }

  function teamStats(data, von, bis) {
    const names = Object.fromEntries(data.players.map(p => [p.id, p.name]));
    const acc = new Map();
    for (const s of data.sessions) {
      if (!inRange(s, von, bis)) continue;
      for (const t of s.teams) {
        if (t.players.length < 2) continue;
        const ids = [...t.players].sort((a, b) => cmp(names[a] || "", names[b] || ""));
        const key = ids.join("|");
        const r = acc.get(key) || {ids, sessions: 0, wins: 0, losses: 0, dates: []};
        r.sessions++; r.wins += t.wins; r.losses += t.losses; r.dates.push(s.date);
        acc.set(key, r);
      }
    }
    return [...acc.values()].map(r => {
      const games = r.wins + r.losses;
      return {ids: r.ids, names: r.ids.map(i => names[i] || "?"), sessions: r.sessions, wins: r.wins, losses: r.losses,
              dates: r.dates, games, rate: rate(r.wins, games)};
    }).sort((x, y) => y.sessions - x.sessions || (y.rate || 0) - (x.rate || 0) || cmpList(x.names, y.names));
  }

  function playerDetail(data, pid, von, bis) {
    const names = Object.fromEntries(data.players.map(p => [p.id, p.name]));
    const history = [];
    for (const s of [...data.sessions].reverse()) {
      if (!inRange(s, von, bis)) continue;
      for (const t of s.teams) if (t.players.includes(pid))
        history.push({session: s.id, date: s.date, team: t.name, mates: t.players.filter(m => m !== pid).map(m => names[m] || "?"),
                      wins: t.wins, losses: t.losses});
      if (!s.teams.some(t => t.players.includes(pid)) && s.present.includes(pid))
        history.push({session: s.id, date: s.date, team: null, mates: [], wins: 0, losses: 0});
    }
    const partners = pairStats(data, von, bis).filter(r => r.ids.includes(pid)).map(r => {
      const other = r.ids[0] === pid ? r.ids[1] : r.ids[0];
      return {id: other, name: names[other] || "?", sessions: r.sessions, games: r.games, wins: r.wins, losses: r.losses, rate: r.rate};
    }).sort((x, y) => y.sessions - x.sessions || (y.rate || 0) - (x.rate || 0) || cmp(x.name, y.name));
    return {history, partners};
  }

  function rankingCsv(data, von, bis) {
    const num = (x, pct) => x == null ? "" : (pct ? (x * 100).toFixed(1) : x.toFixed(2)).replace(".", ",");
    const lines = ["Platz;Name;Teilnahmen;Spiele;Siege;Niederlagen;Siegquote %;Siege je Teilnahme;Niederlagen je Teilnahme;Zuletzt"];
    playerStats(data, von, bis).forEach((r, i) => lines.push([i + 1, r.name.replace(/;/g, ","), r.sessions, r.games, r.wins, r.losses,
      num(r.rate, true), num(r.wins_per_session), num(r.losses_per_session), r.last].join(";")));
    return "\ufeff" + lines.join("\r\n") + "\r\n";
  }

  // ------------------------------------------------------------------ Vorschläge (ranking/vorschlag.py)

  function makeRng(seed) {   // kleiner Zufallsgenerator mit Startwert (mulberry32)
    let a = (seed >>> 0) || 1;
    const random = () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const below = n => Math.floor(random() * n);
    return {random, below,
            shuffle(arr) { for (let i = arr.length - 1; i > 0; i--) { const j = below(i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; } },
            two(n) { const a = below(n); let b = below(n - 1); if (b >= a) b++; return [a, b]; }};
  }

  function teamCount(n, fields) {
    if (n < 2) throw new UserError("Für Teamvorschläge mindestens 2 Spieler auswählen.");
    let t = Math.max(2, Math.ceil(n / K.TEAM_SIZE));
    t += t % 2;
    if (t < 2 * fields) { const more = Math.min(2 * fields, Math.floor(n / K.MIN_TEAM)); t = Math.max(t, more - more % 2); }
    return Math.min(t, n - n % 2);
  }
  function teamSizes(n, t) {
    const base = Math.floor(n / t), extra = n % t;
    return Array.from({length: t}, (_, i) => i < extra ? base + 1 : base);
  }
  const pairKey = (a, b) => a < b ? a + "|" + b : b + "|" + a;

  function recentMates(data, session) {
    const date = session ? session.date : "9999-99-99", sid = session ? session.id : null;
    const earlier = data.sessions.filter(s => s.id !== sid && s.date <= date).slice(-K.REPEAT_SESSIONS);
    const mates = {};
    earlier.reverse().forEach((s, i) => {
      const w = 1 - i / K.REPEAT_SESSIONS;
      for (const t of s.teams) for (let x = 0; x < t.players.length; x++) for (let y = x + 1; y < t.players.length; y++) {
        const k = pairKey(t.players[x], t.players[y]);
        mates[k] = (mates[k] || 0) + w;
      }
    });
    return mates;
  }

  class Problem {
    constructor(ids, strengths, genders, mates, weights) {
      const n = ids.length;
      this.ids = ids;
      this.s = ids.map(i => strengths[i] ?? 0.5);
      this.w = ids.map(i => genders[i] === "w" ? 1 : 0);
      this.mean = this.s.reduce((a, b) => a + b, 0) / n;
      this.wfrac = this.w.reduce((a, b) => a + b, 0) / n;
      this.mates = Array.from({length: n}, () => new Array(n).fill(0));
      for (let x = 0; x < n; x++) for (let y = x + 1; y < n; y++)
        this.mates[x][y] = this.mates[y][x] = mates[pairKey(ids[x], ids[y])] || 0;
      this.wb = weights.balance; this.wg = weights.gender * 10; this.wr = weights.repeat * 10;
    }
    teamCost(team) {
      const k = team.length;
      if (!k) return 0;
      let sum = 0, women = 0, rep = 0;
      for (let x = 0; x < k; x++) {
        sum += this.s[team[x]]; women += this.w[team[x]];
        for (let y = x + 1; y < k; y++) rep += this.mates[team[x]][team[y]];
      }
      return this.wb * (100 * (sum / k - this.mean)) ** 2 + this.wg * (women - k * this.wfrac) ** 2 + this.wr * rep;
    }
    solve(sizes, rng) {
      const order = this.ids.map((_, i) => i);
      rng.shuffle(order);
      const teams = [];
      let pos = 0;
      for (const k of sizes) { teams.push(order.slice(pos, pos + k)); pos += k; }
      const costs = teams.map(t => this.teamCost(t));
      let total = costs.reduce((a, b) => a + b, 0);
      let best = teams.map(t => [...t]), bestTotal = total;
      let temp = Math.max(total / 10, 5);
      const cool = temp > 0.01 ? (0.01 / temp) ** (1 / K.ITERATIONS) : 1;
      for (let it = 0; it < K.ITERATIONS; it++) {
        const [a, b] = rng.two(teams.length);
        const ia = rng.below(teams[a].length), ib = rng.below(teams[b].length);
        [teams[a][ia], teams[b][ib]] = [teams[b][ib], teams[a][ia]];
        const ca = this.teamCost(teams[a]), cb = this.teamCost(teams[b]);
        const delta = ca + cb - costs[a] - costs[b];
        if (delta <= 0 || rng.random() < Math.exp(-delta / temp)) {
          costs[a] = ca; costs[b] = cb; total += delta;
          if (total < bestTotal - 1e-9) { best = teams.map(t => [...t]); bestTotal = total; }
        } else [teams[a][ia], teams[b][ib]] = [teams[b][ib], teams[a][ia]];
        temp *= cool;
      }
      return [best, bestTotal];
    }
  }

  function pairsOf(teams) {
    const out = new Set();
    for (const t of teams) { const s = [...t].sort((a, b) => a - b); for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) out.add(s[i] + "," + s[j]); }
    return out;
  }
  function symDiff(a, b) { let n = 0; for (const x of a) if (!b.has(x)) n++; for (const x of b) if (!a.has(x)) n++; return n; }

  function propose(data, playerIds, fields, teams, mode, session, seed) {
    const known = new Set(data.players.map(p => p.id));
    const ids = [...new Set(playerIds.filter(p => known.has(p)))];
    const n = ids.length;
    const t = teams || teamCount(n, fields);
    if (t < 2 || t > n) throw new UserError(`Mit ${n} Spielern gehen 2 bis ${n} Teams.`);
    if (t % 2) throw new UserError("Die Teamzahl muss gerade sein (2, 4, 6 …).");
    const weights = K.MODES[mode] || K.MODES.ausgeglichen;
    const st = strength(data, session ? session.id : null);
    const genders = Object.fromEntries(data.players.map(p => [p.id, p.gender]));
    const names = Object.fromEntries(data.players.map(p => [p.id, p.name]));
    const mates = recentMates(data, session);
    const prob = new Problem(ids, st, genders, mates, weights);
    const sizes = teamSizes(n, t);
    const rng = makeRng(seed == null ? Math.floor(Math.random() * 2 ** 31) : seed);

    const found = new Map();   // Aufteilung (als Text) → {teams, cost}
    for (let r = 0; r < K.RESTARTS; r++) {
      const [sol, cost] = prob.solve(sizes, rng);
      const norm = sol.map(x => [...x].sort((a, b) => a - b)).sort(cmpNum);
      const key = JSON.stringify(norm);
      if (!found.has(key) || cost < found.get(key).cost) found.set(key, {teams: norm, cost});
    }
    const ranked = [...found.values()].sort((a, b) => a.cost - b.cost);
    const chosen = [];
    const minDiff = ranked.length ? Math.max(4, Math.floor(pairsOf(ranked[0].teams).size / 5)) : 0;
    for (const c of ranked) {
      const pc = pairsOf(c.teams);
      if (chosen.every(o => symDiff(pc, pairsOf(o.teams)) >= minDiff)) chosen.push(c);
      if (chosen.length === K.PROPOSALS) break;
    }
    for (const c of ranked) {   // zu wenige deutlich verschiedene: ähnliche auffüllen
      if (chosen.length === K.PROPOSALS) break;
      if (!chosen.includes(c)) chosen.push(c);
    }
    const out = chosen.map(({teams: key, cost}) => {
      const tlist = key.map(team => {
        const members = team.map(i => ids[i]).sort((a, b) => (st[b] ?? 0.5) - (st[a] ?? 0.5));
        const mean = members.reduce((s, i) => s + (st[i] ?? 0.5), 0) / members.length;
        let rep = 0;
        for (let x = 0; x < members.length; x++) for (let y = x + 1; y < members.length; y++)
          if ((mates[pairKey(members[x], members[y])] || 0) > 0) rep++;
        return {players: members, names: members.map(i => names[i]), strength: round(mean, 4),
                women: members.filter(i => genders[i] === "w").length, men: members.filter(i => genders[i] === "m").length,
                repeat_pairs: rep};
      }).sort((a, b) => b.strength - a.strength);   // stärkere Teams zuerst
      const ss = tlist.map(x => x.strength);
      return {teams: tlist, cost: round(cost, 2), spread: round(Math.max(...ss) - Math.min(...ss), 4),
              repeat_pairs: tlist.reduce((s, x) => s + x.repeat_pairs, 0)};
    });
    let playing = Math.min(t, 2 * fields);
    playing -= playing % 2;
    return {proposals: out, teams: t, sizes: [...new Set(sizes)].sort((a, b) => a - b), playing, waiting: t - playing,
            fields, mode: mode || "ausgeglichen"};
  }
  function cmpNum(a, b) { for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]; return a.length - b.length; }

  // ------------------------------------------------------------------ Anfragen (ranking/server.py)

  function exportInfo() {
    let e = null;
    try { e = JSON.parse(localStorage.getItem(KEY_EXPORT) || "null"); } catch (x) { /* kaputt = nie */ }
    return e && typeof e === "object" ? e : null;
  }
  function fmt(iso) { return iso ? iso.split("-").reverse().join(".") : ""; }

  function payload() {
    const d = lz.data, e = exportInfo();
    return {data: d, rev: `${BOOT_ID}-${lz.rev}`, version: K.APP_VERSION, years: years(d), strength: strength(d),
            modes: Object.fromEntries(Object.entries(K.MODES).map(([k, v]) => [k, {label: v.label, desc: v.desc}])),
            max_fields: K.MAX_FIELDS, team_size: K.TEAM_SIZE, min_team: K.MIN_TEAM,
            repeat_sessions: K.REPEAT_SESSIONS, lokal: true,
            file: `nur auf diesem Handy · zuletzt als Datei gesichert: ${e ? fmt(e.date) : "noch nie"}`,
            undo: lz.undo.length ? lz.undo[lz.undo.length - 1][0] : null,
            redo: lz.redo.length ? lz.redo[lz.redo.length - 1][0] : null,
            ...(lz.notice ? {notice: lz.notice} : {})};
  }

  function exportReminder() {   // Daten liegen nur auf dem Handy: ab und zu an eine Datei-Sicherung erinnern
    if (!lz.data.sessions.length) return null;
    const e = exportInfo();
    if (e && e.text === lz.text) return null;
    const days = e ? (Date.parse(today()) - Date.parse(e.date)) / 864e5 : Infinity;
    if (days < EXPORT_REMIND_DAYS) return null;
    return (e ? `Die letzte Datei-Sicherung ist vom ${fmt(e.date)}.` : "Die Daten wurden noch nie als Datei gesichert.") +
      " Sie liegen nur in dieser App – bitte unten „💾 Daten als Datei speichern“ tippen und die Datei z. B. an den PC schicken.";
  }

  let started = false;
  function handle(path, body) {
    const url = new URL(path, "http://lokal");
    const q = k => url.searchParams.get(k) || null;
    const p = url.pathname;
    if (!started) { load(); lz.notice = lz.notice || exportReminder(); started = true; }
    else if (body === undefined && changedElsewhere()) load();
    if (body === undefined) {
      if (p === "/api/data") return payload();
      if (p === "/api/stats") return {players: playerStats(lz.data, q("von"), q("bis")), pairs: pairStats(lz.data, q("von"), q("bis")),
                                      teams: teamStats(lz.data, q("von"), q("bis"))};
      if (p === "/api/player") return playerDetail(lz.data, q("id") || "", q("von"), q("bis"));
      throw Object.assign(new Error("nicht gefunden"), {status: 404});
    }
    if (!body || typeof body !== "object") throw new UserError("Ungültige Anfrage – bitte Seite neu laden.");
    const conflict = () => {
      load();
      const out = payload();
      out.error = "Der Stand wurde inzwischen in einem anderen Fenster der App geändert. Die Seite zeigt jetzt den " +
                  "gespeicherten Stand – bitte die letzte Eingabe prüfen.";
      throw Object.assign(new Error(out.error), {status: 409, data: out});
    };
    if (p === "/api/save") {
      if (body.rev !== `${BOOT_ID}-${lz.rev}` || changedElsewhere()) conflict();
      save(body.data, String(body.label || "Änderung").slice(0, 80));
      return payload();
    }
    if (["/api/import", "/api/undo", "/api/redo"].includes(p) && changedElsewhere()) conflict();
    if (p === "/api/import") {
      const message = importText(body.text, String(body.name || "Datei").slice(0, 60));
      return {...payload(), message};
    }
    if (p === "/api/undo" || p === "/api/redo") {   // erst den Schritt ausführen, dann den neuen Stand melden
      const message = p === "/api/undo" ? "Zurückgenommen: " + step(lz.undo, lz.redo) : "Wiederholt: " + step(lz.redo, lz.undo);
      return {...payload(), message};
    }
    if (p === "/api/propose") {
      const session = lz.data.sessions.find(s => s.id === body.session) || null;
      const f = Number.isInteger(body.fields) && body.fields >= 1 && body.fields <= K.MAX_FIELDS ? body.fields : 2;
      const t = Number.isInteger(body.teams) && body.teams >= 2 ? body.teams : null;
      return propose(lz.data, Array.isArray(body.players) ? body.players : [], f, t, body.mode, session,
                     Number.isInteger(body.seed) ? body.seed : null);
    }
    if (p === "/api/notice_seen") { lz.notice = null; return {ok: true}; }
    throw Object.assign(new Error("nicht gefunden"), {status: 404});
  }

  // Wie über das Netz: Anfrage und Antwort als Kopie (app.js ändert D weiter – das darf den
  // gespeicherten Stand hier nicht mit verändern).
  async function api(path, body) {
    try {
      return clone(handle(path, body === undefined ? undefined : clone(body)));
    } catch (e) {
      if (e instanceof UserError) throw Object.assign(new Error(e.message), {status: 400, data: {error: e.message}});
      if (e.status) throw e;
      console.error(e);
      throw Object.assign(new Error("Interner Fehler: " + e.message), {status: 500, data: {}});
    }
  }

  function saveFile(name, content, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([content], {type}));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }

  function download(path) {
    const url = new URL(path, "http://lokal");
    if (url.pathname === "/api/export.json") {
      saveFile(`opengym_ranking_${today()}.json`, dumpFile(lz.data), "application/json");
      localStorage.setItem(KEY_EXPORT, JSON.stringify({date: today(), text: lz.text}));
    } else if (url.pathname === "/api/rangliste.csv") {
      saveFile(`opengym_rangliste_${stamp()}.csv`, rankingCsv(lz.data, url.searchParams.get("von") || null, url.searchParams.get("bis") || null),
               "text/csv;charset=utf-8");
    }
  }

  // Offline-Betrieb (Service Worker) und Bitte an den Browser, die Daten nie von sich aus zu löschen
  if ("serviceWorker" in navigator && location.protocol !== "file:")
    navigator.serviceWorker.register("sw.js").catch(e => console.warn("Service Worker:", e));
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  // nur für Tests: dieselben Rechnungen wie in Python
  const intern = {normalize, strength, playerStats, pairStats, teamStats, playerDetail, rankingCsv, teamCount, teamSizes, propose, recentMates};
  return {api, download, intern};
})();
