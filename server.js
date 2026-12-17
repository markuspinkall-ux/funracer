#!/usr/bin/env node
// Spieleserver: liefert das Spiel aus und kümmert sich um Registrierung und Anmeldung.
// Braucht nur Node.js (ab Version 18), keine Zusatzpakete.
//
// Starten:   node server.js            (Port 3000)
//            PORT=8080 node server.js  (anderer Port)
//
// Konten liegen in data/benutzer.json (Passwörter nur als sicherer Hash),
// Anmeldungen in data/sitzungen.json. Der Ordner data/ wird nie ausgeliefert.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });
const BENUTZER_DATEI = path.join(DATA, 'benutzer.json');
const SITZUNG_DATEI = path.join(DATA, 'sitzungen.json');
const SITZUNG_TAGE = 30;

function lies(datei, standard) {
  try { return JSON.parse(fs.readFileSync(datei, 'utf8')); } catch (e) { return standard; }
}
function schreibe(datei, daten) {
  const tmp = datei + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(daten, null, 1));
  fs.renameSync(tmp, datei);
}
let benutzer = lies(BENUTZER_DATEI, {});
// Gibt es noch keinen Admin, wird das älteste Konto zum Admin (= der Ersteller)
if (Object.keys(benutzer).length && !Object.values(benutzer).some(b => b.admin)) {
  const aeltester = Object.values(benutzer).sort((a, b) => String(a.erstellt).localeCompare(String(b.erstellt)))[0];
  aeltester.admin = true;
  schreibe(BENUTZER_DATEI, benutzer);
  console.log('Admin:', aeltester.name);
}   // schlüssel (klein) -> { name, salt, hash, erstellt, letzterLogin }
let sitzungen = lies(SITZUNG_DATEI, {});   // token -> { schluessel, ablauf }
// Lobby-Chat: die letzten Nachrichten in data/chat.json (übersteht einen Neustart)
const CHAT_DATEI = path.join(DATA, 'chat.json'), CHAT_MAX = 200;
const chat = lies(CHAT_DATEI, []).filter(m => m && typeof m.id === 'number').slice(-CHAT_MAX);
let chatNr = chat.length ? chat[chat.length - 1].id : 0, chatTimer = null;
const chatSperre = new Map();
function chatSpeichern() { if (!chatTimer) chatTimer = setTimeout(() => { chatTimer = null; schreibe(CHAT_DATEI, chat); }, 1000); }
function chatSeit(seit) { const n = Number(seit) || 0; return chat.filter(m => m.id > n).slice(-50); }

function hashe(passwort, salt) {
  return crypto.scryptSync(passwort, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
}
function passwortStimmt(passwort, b) {
  const a = Buffer.from(hashe(passwort, b.salt), 'hex');
  const h = Buffer.from(b.hash, 'hex');
  return a.length === h.length && crypto.timingSafeEqual(a, h);
}
function neueSitzung(schluessel) {
  const token = crypto.randomBytes(32).toString('hex');
  sitzungen[token] = { schluessel, ablauf: Date.now() + SITZUNG_TAGE * 864e5 };
  for (const [t, s] of Object.entries(sitzungen)) if (s.ablauf < Date.now()) delete sitzungen[t];
  schreibe(SITZUNG_DATEI, sitzungen);
  return token;
}
function sitzungAus(req) {
  const m = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '');
  if (!m) return null;
  const s = sitzungen[m[1]];
  if (!s || s.ablauf < Date.now() || !benutzer[s.schluessel]) return null;
  return { token: m[1], ...s };
}

// einfacher Schutz gegen Durchprobieren von Passwörtern
const online = new Map();   // schlüssel -> letztes Lebenszeichen
const versuche = new Map();
function gebremst(ip) {
  const jetzt = Date.now();
  const v = versuche.get(ip) || { n: 0, seit: jetzt };
  if (jetzt - v.seit > 10 * 60e3) { v.n = 0; v.seit = jetzt; }
  v.n++;
  versuche.set(ip, v);
  return v.n > 20;
}

// Admin = erstes registriertes Konto, zusätzlich alle Namen aus ADMINS (z. B. ADMINS=Markus node server.js)
const ADMINS = (process.env.ADMINS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
const istAdmin = b => !!(b && (b.admin || ADMINS.includes(b.name.toLowerCase())));

const NAME_REGEL = /^[A-Za-z0-9ÄÖÜäöüß_-]{3,20}$/;

// Charakter aus dem Editor prüfen: nur bekannte Felder mit gültigen Werten übernehmen
const FARBE = /^#[0-9a-fA-F]{6}$/;
function pruefeCharakter(c) {
  if (!c || typeof c !== 'object') return null;
  const name = typeof c.name === 'string' ? c.name.trim() : '';
  const alter = Math.round(Number(c.alter));
  const zahl = v => Math.min(1, Math.max(0, Number(v) || 0));
  if (name.length < 2 || name.length > 20 || /[<>]/.test(name)) return null;
  if (!Number.isFinite(alter) || alter < 1 || alter > 120) return null;
  for (const f of ['haut', 'haarFarbe', 'oberteil', 'hose', 'schuhe']) if (!FARBE.test(c[f] || '')) return null;
  if (!['glatze', 'kurz', 'lang', 'zopf', 'locken', 'irokese'].includes(c.frisur)) return null;
  if (!['keiner', 'stoppeln', 'voll'].includes(c.bart)) return null;
  return {
    name, alter, koerper: zahl(c.koerper), groesse: zahl(c.groesse), haarLaenge: zahl(c.haarLaenge),
    haut: c.haut, haarFarbe: c.haarFarbe, oberteil: c.oberteil, hose: c.hose, schuhe: c.schuhe,
    frisur: c.frisur, bart: c.bart, brille: !!c.brille
  };
}


// ---------- Online-Rennen: Warteraum je Cup, dann gemeinsames Cup-Rennen. Fehlende Plätze bis 8 fahren KI-Fahrer. ----------
// Jeder Spieler rechnet sein eigenes Kart und schickt Lage und Fortschritt; der „Host“ (erster Spieler) rechnet die KI.
const RENNEN_MAX = 8, WARTEZEIT = 20000, LADEZEIT = 7000, ZWISCHENZEIT = 11000, NACH_ERSTEM = 45000, MAX_DAUER = 6 * 60000, ENDE_ZEIT = 25000, WEG_NACH = 8000;
const PUNKTE_STD = [7, 5, 4, 3, 3, 2, 1, 0];
function punkteTabelle() { const c = lies(path.join(ROOT, 'config.json'), {}); return Array.isArray(c.punkte) && c.punkte.length && c.punkte.every(n => typeof n === 'number') ? c.punkte : PUNKTE_STD; }
const raeume = new Map();
let raumNr = 0;
function cupStrecken(cupId, vomSpieler) {
  const cfg = lies(path.join(ROOT, 'config.json'), {});
  const ids = new Set((cfg.strecken || []).map(x => x.id)), c = (cfg.cups || []).find(x => x.id === cupId);
  const ausConfig = c && Array.isArray(c.strecken) ? c.strecken.filter(id => ids.has(id)) : [];
  const liste = ausConfig.length ? ausConfig : (Array.isArray(vomSpieler) ? vomSpieler.filter(x => typeof x === 'string' && x.length < 60) : []);
  return liste.slice(0, 4);
}
const aktiveSpieler = r => [...r.spieler.values()].filter(p => !p.weg);
function hostVon(r) {
  const reihe = r.teilnehmer ? r.teilnehmer.filter(t => t.mensch).map(t => r.spieler.get(t.id)) : [...r.spieler.values()];
  const h = reihe.find(p => p && !p.weg);
  return h ? h.id : null;
}
function streckeStart(r) {
  r.phase = 'fahren'; r.start = Date.now() + LADEZEIT; r.ersterFertig = 0; r.kiDaten = {}; r.ergebnis = null;
  for (const p of r.spieler.values()) { p.fertig = null; p.f = -1e9; p.s = null; }
}
function rennenLos(r) {
  const menschen = aktiveSpieler(r).sort((a, b) => a.beitritt - b.beitritt);
  r.teilnehmer = menschen.map(p => ({ id: p.id, name: p.name, fahrer: p.fahrer, mensch: true, punkte: 0 }));
  for (let i = 0; r.teilnehmer.length < RENNEN_MAX; i++) r.teilnehmer.push({ id: 'ki' + i, name: null, fahrer: null, mensch: false, ki: i, punkte: 0 });
  r.idx = 0;
  streckeStart(r);
  console.log(`Rennen ${r.id}: ${menschen.map(p => p.name).join(', ')} + ${RENNEN_MAX - menschen.length} KI`);
}
function streckeEnde(r) {
  const liste = r.teilnehmer.map(t => {
    if (t.mensch) { const p = r.spieler.get(t.id), weg = !p || p.weg; return { id: t.id, fertig: weg ? null : p.fertig, f: weg ? -1e12 : p.f, weg }; }
    const k = r.kiDaten[t.id] || {};
    return { id: t.id, fertig: k.fertig ?? null, f: k.f ?? -1e9 };
  });
  liste.sort((a, b) => (a.fertig != null && b.fertig != null) ? a.fertig - b.fertig : a.fertig != null ? -1 : b.fertig != null ? 1 : b.f - a.f);
  const P = punkteTabelle();
  liste.forEach((e, i) => { const t = r.teilnehmer.find(x => x.id === e.id); e.platz = i + 1; e.punkte = e.weg ? 0 : P[i] || 0; t.punkte += e.punkte; });
  r.ergebnis = liste; r.phase = 'zwischen'; r.phaseBis = Date.now() + ZWISCHENZEIT;
}
function raumSchritt(r) {
  const jetzt = Date.now();
  for (const p of r.spieler.values()) if (!p.weg && jetzt - p.letzte > WEG_NACH) p.weg = true;
  const aktiv = aktiveSpieler(r);
  if (!aktiv.length) { raeume.delete(r.id); return; }
  if (r.phase === 'warten') { if (aktiv.length >= RENNEN_MAX || jetzt - r.erstellt >= WARTEZEIT) rennenLos(r); }
  else if (r.phase === 'fahren') {
    const menschen = aktiv.filter(p => r.teilnehmer.some(t => t.id === p.id));
    if (!menschen.length) { raeume.delete(r.id); return; }
    if (menschen.every(p => p.fertig != null) || (r.ersterFertig && jetzt - r.ersterFertig > NACH_ERSTEM) || jetzt - r.start > MAX_DAUER) streckeEnde(r);
  } else if (r.phase === 'zwischen' && jetzt >= r.phaseBis) {
    if (r.idx + 1 < r.strecken.length) { r.idx++; streckeStart(r); } else { r.phase = 'ende'; r.phaseBis = jetzt + ENDE_ZEIT; }
  } else if (r.phase === 'ende' && jetzt >= r.phaseBis) raeume.delete(r.id);
}
setInterval(() => { for (const r of [...raeume.values()]) raumSchritt(r); }, 1000);
function raumAntwort(r, ich) {
  const jetzt = Date.now(), host = hostVon(r), daten = {};
  if (r.phase !== 'warten') {
    for (const p of r.spieler.values()) if (p.id !== ich && !p.weg && p.s) daten[p.id] = { s: p.s, f: p.f, fertig: p.fertig };
    if (host !== ich) for (const [id, k] of Object.entries(r.kiDaten || {})) daten[id] = k;
  }
  return {
    jetzt, raum: r.id, cup: r.cup, phase: r.phase, start: r.start || 0, bis: r.phase === 'warten' ? r.erstellt + WARTEZEIT : r.phaseBis || 0,
    idx: r.idx || 0, strecken: r.strecken, ich, host: host === ich,
    wartend: r.phase === 'warten' ? aktiveSpieler(r).sort((a, b) => a.beitritt - b.beitritt).map(p => ({ name: p.name, fahrer: p.fahrer })) : undefined,
    teilnehmer: r.teilnehmer ? r.teilnehmer.map(t => ({ ...t, weg: t.mensch ? !r.spieler.get(t.id) || r.spieler.get(t.id).weg : false })) : undefined,
    daten, ergebnis: r.ergebnis || undefined
  };
}
const zahlen = (a, n) => Array.isArray(a) && a.length <= n && a.every(x => typeof x === 'number' && Number.isFinite(x));

function antworte(res, code, daten) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(daten));
}
function koerper(req) {
  return new Promise((ok, fehler) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 20000) { fehler(new Error('zu groß')); req.destroy(); } });
    req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch (e) { fehler(e); } });
    req.on('error', fehler);
  });
}

async function api(befehl, req, res) {
  const ip = req.socket.remoteAddress || '?';
  if (befehl === 'status' && req.method === 'GET') {
    return antworte(res, 200, { ok: true, spieler: Object.keys(benutzer).length });
  }
  if (befehl === 'registrieren' && req.method === 'POST') {
    if (gebremst(ip)) return antworte(res, 429, { fehler: 'Zu viele Versuche. Bitte in ein paar Minuten nochmal.' });
    const { name, passwort } = await koerper(req);
    if (typeof name !== 'string' || !NAME_REGEL.test(name)) return antworte(res, 400, { fehler: 'Der Name muss 3–20 Zeichen lang sein (Buchstaben, Zahlen, _ und -).' });
    if (typeof passwort !== 'string' || passwort.length < 6 || passwort.length > 200) return antworte(res, 400, { fehler: 'Das Passwort muss mindestens 6 Zeichen lang sein.' });
    const schluessel = name.toLowerCase();
    if (benutzer[schluessel]) return antworte(res, 409, { fehler: 'Diesen Namen gibt es schon.' });
    const salt = crypto.randomBytes(16).toString('hex');
    const erster = Object.keys(benutzer).length === 0;   // das erste Konto gehört dem Ersteller (Admin)
    benutzer[schluessel] = { name, salt, hash: hashe(passwort, salt), erstellt: new Date().toISOString(), letzterLogin: new Date().toISOString(), admin: erster };
    schreibe(BENUTZER_DATEI, benutzer);
    console.log('Neu registriert:', name);
    return antworte(res, 200, { token: neueSitzung(schluessel), name, admin: istAdmin(benutzer[schluessel]) });
  }
  if (befehl === 'login' && req.method === 'POST') {
    if (gebremst(ip)) return antworte(res, 429, { fehler: 'Zu viele Versuche. Bitte in ein paar Minuten nochmal.' });
    const { name, passwort } = await koerper(req);
    const b = typeof name === 'string' ? benutzer[name.toLowerCase()] : null;
    if (!b || typeof passwort !== 'string' || !passwortStimmt(passwort, b)) return antworte(res, 401, { fehler: 'Name oder Passwort stimmt nicht.' });
    b.letzterLogin = new Date().toISOString();
    schreibe(BENUTZER_DATEI, benutzer);
    return antworte(res, 200, { token: neueSitzung(name.toLowerCase()), name: b.name, admin: istAdmin(b) });
  }
  if (befehl === 'ich' && req.method === 'GET') {
    const s = sitzungAus(req);
    if (!s) return antworte(res, 401, { fehler: 'Nicht angemeldet.' });
    const b = benutzer[s.schluessel];
    return antworte(res, 200, { name: b.name, erstellt: b.erstellt, admin: istAdmin(b) });
  }
  if (befehl === 'charakter') {
    const sitz = sitzungAus(req);
    if (!sitz) return antworte(res, 401, { fehler: 'Nicht angemeldet.' });
    const b = benutzer[sitz.schluessel];
    if (req.method === 'GET') return antworte(res, 200, { charakter: b.charakter || null });
    if (req.method === 'POST') {
      const c = pruefeCharakter(await koerper(req));
      if (!c) return antworte(res, 400, { fehler: 'Ungültige Charakterdaten.' });
      b.charakter = c;
      schreibe(BENUTZER_DATEI, benutzer);
      return antworte(res, 200, { ok: true });
    }
  }
  // ---------- Patch-System (nur Admin): geänderte Dateien hochladen, ohne data/ anzufassen ----------
  if (['dateien', 'datei', 'neustart', 'update'].includes(befehl)) {
    const sitz = sitzungAus(req);
    if (!sitz || !istAdmin(benutzer[sitz.schluessel])) return antworte(res, 403, { fehler: 'Nur für den Admin.' });
    if (befehl === 'dateien' && req.method === 'GET') return antworte(res, 200, { dateien: dateiListe() });
    if (befehl === 'update') {
      const installiert = lies(VERSION_DATEI, {});
      if (req.method === 'GET') {
        try { return antworte(res, 200, { repo: GITHUB_REPO, installiert: installiert.sha || null, installiertKurz: installiert.sha ? installiert.sha.slice(0, 7) : null, neu: await ghNeueste() }); }
        catch (e) { return antworte(res, 200, { repo: GITHUB_REPO, installiert: installiert.sha || null, fehler: e.message }); }
      }
      if (req.method === 'POST') {
        try {
          const neu = await ghNeueste(), geaendert = [];
          // Dateiliste aus der NEUEN server.js übernehmen – sonst kämen neue Dateien (z. B. neue Fahrer) erst beim zweiten Update
          const liste = [...UPDATE_DATEIEN];
          try {
            const neuerServer = await ghDatei(neu.sha, 'server.js'), m = neuerServer && neuerServer.toString().match(/const UPDATE_DATEIEN = \[([^\]]*)\]/);
            if (m) for (const [, f] of m[1].matchAll(/'([^']+)'/g)) if (/^[\w./-]+$/.test(f) && !f.split('/').some(t => t === '..' || t === '.' || t === '') && !liste.includes(f)) liste.push(f);
          } catch (e) {}
          for (const f of liste) {
            const buf = await ghDatei(neu.sha, f);
            if (!buf) continue;
            const ziel = path.join(ROOT, f);
            let alt = null; try { alt = fs.readFileSync(ziel); } catch (e) {}
            if (alt && alt.equals(buf)) continue;
            fs.mkdirSync(path.dirname(ziel), { recursive: true });
            fs.writeFileSync(ziel + '.upload', buf); fs.renameSync(ziel + '.upload', ziel);
            geaendert.push(f);
          }
          schreibe(VERSION_DATEI, { sha: neu.sha, nachricht: neu.nachricht, datum: neu.datum, eingespielt: new Date().toISOString() });
          const neustart = geaendert.includes('server.js');
          console.log('Update von GitHub', neu.kurz, geaendert.join(', ') || '(keine Änderungen)');
          antworte(res, 200, { ok: true, version: neu, geaendert, neustart });
          if (neustart) setTimeout(() => process.exit(0), 600);
        } catch (e) { antworte(res, 500, { fehler: e.message }); }
        return;
      }
    }
    if (befehl === 'neustart' && req.method === 'POST') {
      antworte(res, 200, { ok: true });
      console.log('Neustart auf Wunsch des Admins …');
      setTimeout(() => process.exit(0), 400);
      return;
    }
    if (befehl === 'datei') {
      const pfad = new URL(req.url, 'http://x').searchParams.get('pfad') || '';
      if (!PATCH_REGEL.test(pfad) || pfad.split('/').some(t => t === '..' || t === '.' || t === '' || t.startsWith('.'))) return antworte(res, 400, { fehler: 'Ungültiger Pfad.' });
      const ziel = path.join(ROOT, pfad);
      if (!ziel.startsWith(ROOT + path.sep)) return antworte(res, 400, { fehler: 'Ungültiger Pfad.' });
      if (req.method === 'DELETE') { try { fs.unlinkSync(ziel); } catch (e) {} return antworte(res, 200, { ok: true }); }
      if (req.method === 'PUT') {
        fs.mkdirSync(path.dirname(ziel), { recursive: true });
        const tmp = ziel + '.upload';
        let groesse = 0, abbruch = false;
        const aus = fs.createWriteStream(tmp);
        req.on('data', c => { groesse += c.length; if (groesse > 300 * 1024 * 1024 && !abbruch) { abbruch = true; req.destroy(); aus.destroy(); try { fs.unlinkSync(tmp); } catch (e) {} } });
        req.pipe(aus);
        aus.on('finish', () => {
          if (abbruch) return;
          fs.renameSync(tmp, ziel);
          console.log('Patch:', pfad, Math.round(groesse / 1024) + ' KB');
          antworte(res, 200, { ok: true });
        });
        aus.on('error', () => { if (!res.headersSent) antworte(res, 500, { fehler: 'Schreiben fehlgeschlagen.' }); });
        return;
      }
    }
    return antworte(res, 405, { fehler: 'Nicht erlaubt.' });
  }
  if (befehl === 'chat' && req.method === 'POST') {
    const sitz = sitzungAus(req);
    if (!sitz || !benutzer[sitz.schluessel]) return antworte(res, 401, { fehler: 'Nicht angemeldet.' });
    const { text, seit } = await koerper(req);
    const t = String(text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
    if (!t) return antworte(res, 400, { fehler: 'Leere Nachricht.' });
    const zuletzt = chatSperre.get(sitz.schluessel) || 0;
    if (Date.now() - zuletzt < 700) return antworte(res, 429, { fehler: 'Nicht so schnell 🙂' });
    chatSperre.set(sitz.schluessel, Date.now());
    chat.push({ id: ++chatNr, name: benutzer[sitz.schluessel].name, text: t, zeit: Date.now() });
    if (chat.length > CHAT_MAX) chat.splice(0, chat.length - CHAT_MAX);
    chatSpeichern();
    online.set(sitz.schluessel, Date.now());
    return antworte(res, 200, { chat: chatSeit(seit) });
  }
  if (befehl === 'lobby' && req.method === 'POST') {
    // Lebenszeichen: wer sich in den letzten 15 Sekunden gemeldet hat, gilt als online
    const sitz = sitzungAus(req);
    if (!sitz) return antworte(res, 401, { fehler: 'Nicht angemeldet.' });
    let seit = 0;
    try { seit = (await koerper(req)).seit; } catch (e) {}
    online.set(sitz.schluessel, Date.now());
    const grenze = Date.now() - 15000;
    for (const [k, t] of online) if (t < grenze) online.delete(k);
    const namen = [...online.keys()].map(k => benutzer[k] && benutzer[k].name).filter(Boolean).sort((a, b) => a.localeCompare(b, 'de'));
    return antworte(res, 200, { online: namen, chat: chatSeit(seit) });
  }
  if (befehl === 'rennen' && req.method === 'POST') {
    const sitz = sitzungAus(req);
    if (!sitz || !benutzer[sitz.schluessel]) return antworte(res, 401, { fehler: 'Für Online-Rennen bitte anmelden.' });
    const ich = sitz.schluessel, b = await koerper(req);
    online.set(ich, Date.now());
    if (b.aktion === 'beitreten') {
      for (const r of raeume.values()) { const p = r.spieler.get(ich); if (p) p.weg = true; }   // nur in einem Rennen gleichzeitig
      const cup = String(b.cup || '').slice(0, 60), strecken = cupStrecken(cup, b.strecken);
      if (!strecken.length) return antworte(res, 400, { fehler: 'In diesem Cup sind noch keine Strecken.' });
      let r = [...raeume.values()].find(x => x.phase === 'warten' && x.cup === cup && aktiveSpieler(x).length < RENNEN_MAX);
      if (!r) { r = { id: 'r' + (++raumNr) + Date.now().toString(36), cup, strecken, phase: 'warten', erstellt: Date.now(), spieler: new Map(), kiDaten: {} }; raeume.set(r.id, r); }
      r.spieler.set(ich, { id: ich, name: benutzer[ich].name, fahrer: Math.max(0, Math.min(FAHRER_MAX - 1, Math.round(Number(b.fahrer) || 0))), beitritt: Date.now(), letzte: Date.now(), weg: false, f: -1e9, fertig: null, s: null });
      raumSchritt(r);
      return antworte(res, 200, raumAntwort(r, ich));
    }
    const r = raeume.get(String(b.raum || ''));
    const p = r && r.spieler.get(ich);
    if (!r || !p || p.weg) return antworte(res, 404, { fehler: 'Dieses Rennen gibt es nicht mehr.' });
    if (b.aktion === 'verlassen') { p.weg = true; raumSchritt(r); return antworte(res, 200, { ok: true }); }
    p.letzte = Date.now();
    if (r.phase === 'fahren') {
      if (zahlen(b.s, 16)) p.s = b.s;
      if (typeof b.f === 'number' && Number.isFinite(b.f)) p.f = b.f;
      const laeuft = Date.now() - r.start > 8000;   // Zieldaten erst, wenn die Strecke wirklich läuft (nicht die der vorigen)
      if (laeuft && p.fertig == null && typeof b.fertig === 'number' && b.fertig > 0) { p.fertig = b.fertig; if (!r.ersterFertig) r.ersterFertig = Date.now(); }
      if (laeuft && hostVon(r) === ich && Array.isArray(b.ki)) for (const k of b.ki.slice(0, RENNEN_MAX)) {
        if (!k || typeof k.id !== 'string' || !/^ki\d$/.test(k.id) || !zahlen(k.s, 16)) continue;
        const alt = r.kiDaten[k.id] || {};
        r.kiDaten[k.id] = { s: k.s, f: typeof k.f === 'number' ? k.f : alt.f, fertig: alt.fertig ?? (typeof k.fertig === 'number' && k.fertig > 0 ? k.fertig : null) };
        if (r.kiDaten[k.id].fertig && !r.ersterFertig) r.ersterFertig = Date.now();
      }
    }
    raumSchritt(r);
    if (!raeume.has(r.id)) return antworte(res, 404, { fehler: 'Dieses Rennen ist vorbei.' });
    return antworte(res, 200, raumAntwort(r, ich));
  }
  if (befehl === 'abmelden' && req.method === 'POST') {
    const s = sitzungAus(req);
    if (s) { online.delete(s.schluessel); delete sitzungen[s.token]; schreibe(SITZUNG_DATEI, sitzungen); }
    return antworte(res, 200, { ok: true });
  }
  antworte(res, 404, { fehler: 'Unbekannt.' });
}

// ---------- Updates von GitHub ----------
// Der Spielcode liegt im Repository; deine Inhalte (assets/, config.json) und Konten (data/) nicht.
// Anderes Repository/Zweig:  GITHUB_REPO=name/repo GITHUB_BRANCH=main sh start.sh
// Privates Repository:       zusätzlich GITHUB_TOKEN=...
const GITHUB_REPO = process.env.GITHUB_REPO || 'markuspinkall-ux/funracer';
const GITHUB_ZWEIG = process.env.GITHUB_BRANCH || 'main';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const FAHRER_MAX = 16;   // Fahrerplätze zur Auswahl (im Rennen fahren trotzdem höchstens RENNEN_MAX)
const UPDATE_DATEIEN = ['index.html', 'server.js', 'start.sh', 'install.sh', 'standard/yebisu.glb', 'standard/troll.glb', 'standard/maki.glb', 'standard/metti.glb', 'standard/chris.glb', 'standard/ungoll.glb', 'standard/skybuero.glb', 'standard/mustang.glb', 'standard/bafti.glb'];
const VERSION_DATEI = path.join(DATA, 'version.json');
const ghKopf = () => ({ 'User-Agent': 'fun-racer-server', Accept: 'application/vnd.github+json', ...(GITHUB_TOKEN ? { Authorization: 'Bearer ' + GITHUB_TOKEN } : {}) });
async function ghNeueste() {
  const r = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/commits/${GITHUB_ZWEIG}`, { headers: ghKopf() });
  if (r.status === 404 || r.status === 409) throw new Error(`Repository ${GITHUB_REPO} nicht gefunden oder noch leer.`);
  if (!r.ok) throw new Error('GitHub antwortet mit Fehler ' + r.status);
  const c = await r.json();
  return { sha: c.sha, kurz: c.sha.slice(0, 7), nachricht: (c.commit.message || '').split('\n')[0], datum: c.commit.committer && c.commit.committer.date };
}
async function ghDatei(sha, pfad) {
  const r = await fetch(`https://raw.githubusercontent.com/${GITHUB_REPO}/${sha}/${pfad}`, { headers: GITHUB_TOKEN ? { Authorization: 'Bearer ' + GITHUB_TOKEN } : {} });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${pfad}: GitHub-Fehler ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

// Welche Dateien per Patch geändert werden dürfen (nie data/)
const PATCH_REGEL = /^(index\.html|config\.json|server\.js|LIESMICH\.txt|start\.sh|install\.sh|standard\/[A-Za-z0-9_.\-]+|assets\/[A-Za-z0-9ÄÖÜäöüß _.\-\/]+)$/;
function dateiListe() {
  const liste = {};
  const pruefe = rel => { try { liste[rel] = crypto.createHash('sha1').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex'); } catch (e) {} };
  for (const f of ['index.html', 'config.json', 'server.js', 'LIESMICH.txt', 'start.sh', 'install.sh']) pruefe(f);
  const lauf = dir => {
    let eintraege = [];
    try { eintraege = fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }); } catch (e) { return; }
    for (const e of eintraege) { const rel = dir + '/' + e.name; if (e.name.startsWith('.')) continue; e.isDirectory() ? lauf(rel) : pruefe(rel); }
  };
  lauf('assets');
  return liste;
}

const TYPEN = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.ogv': 'video/ogg', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.glb': 'model/gltf-binary', '.txt': 'text/plain; charset=utf-8'
};

function datei(req, res, pfad) {
  let rel;
  try { rel = decodeURIComponent(pfad); } catch (e) { res.writeHead(400); return res.end(); }
  rel = path.normalize(rel).replace(/^([/\\])+/, '');
  if (rel === '' || rel.endsWith(path.sep)) rel = path.join(rel, 'index.html');
  const voll = path.join(ROOT, rel);
  const erste = rel.split(path.sep)[0];
  // nie ausliefern: data-Ordner, Server-Skript, versteckte Dateien
  if (!voll.startsWith(ROOT + path.sep) || erste === 'data' || rel === 'server.js' || rel === 'start.sh' || rel === 'install.sh' || rel.split(path.sep).some(t => t.startsWith('.'))) {
    res.writeHead(404); return res.end('Nicht gefunden');
  }
  fs.stat(voll, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('Nicht gefunden'); }
    const typ = TYPEN[path.extname(voll).toLowerCase()] || 'application/octet-stream';
    const kopf = { 'Content-Type': typ, 'Content-Length': st.size };
    if (/\.(html|json)$/.test(voll)) kopf['Cache-Control'] = 'no-cache';
    // Teilabruf (Video/Musik spulen)
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range) {
      const start = range[1] ? Number(range[1]) : 0;
      const ende = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
      if (start > ende || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...kopf, 'Content-Length': ende - start + 1, 'Content-Range': `bytes ${start}-${ende}/${st.size}`, 'Accept-Ranges': 'bytes' });
      return fs.createReadStream(voll, { start, end: ende }).pipe(res);
    }
    res.writeHead(200, { ...kopf, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(voll).pipe(res);
  });
}

http.createServer(async (req, res) => {
  try {
    const pfad = new URL(req.url, 'http://x').pathname;
    const m = /\/api\/([a-z]+)$/.exec(pfad);
    if (m) return await api(m[1], req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    datei(req, res, pfad);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) antworte(res, 500, { fehler: 'Serverfehler.' });
  }
}).listen(PORT, () => console.log(`Spieleserver läuft auf http://localhost:${PORT}  (${Object.keys(benutzer).length} Konten)`));
