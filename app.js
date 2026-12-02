'use strict';
/* Dannschn – Spielleiter-App
   Alles wird automatisch im Browser-Speicher (localStorage) des Geräts gesichert. */

const KEY = 'dannschn-v1';
const $ = s => document.querySelector(s);
const uid = () => Math.random().toString(36).slice(2, 9);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const d20 = () => 1 + Math.floor(Math.random() * 20);

const DEF_ATTRS = ['STÄ', 'GES', 'KON', 'INT', 'WEI', 'CHA'];

const newPlayer = i => ({
  id: uid(), name: 'Spieler ' + (i + 1), cls: '', level: 1,
  hp: 20, maxHp: 20, temp: 0, mp: 10, maxMp: 10, ap: 3, ac: 5, initBonus: 0, init: null,
  attrs: DEF_ATTRS.map(() => 10), notes: ''
});

const defaults = () => ({
  settings: {
    playerCount: 4, fontScale: 140, lowHp: 25,
    light: false, enemyNumbers: true, skipDown: true, vibrate: true, sound: true, fullscreen: true,
    attrNames: [...DEF_ATTRS]
  },
  players: [0, 1, 2, 3].map(newPlayer),
  enemies: [],
  templates: {},
  assign: {},   // Spielername -> Charakter (für automatisches Wieder-Zuweisen)
  draft: {},    // halb ausgefülltes Gegner-Formular
  sel: null,    // offener Charakterbogen
  fight: false, // läuft gerade ein Kampf?
  round: 1,
  turnId: null,
  tab: 'kampf'
});

function normalize(d) {
  const def = defaults();
  const s = { ...def, ...d, settings: { ...def.settings, ...(d.settings || {}) } };
  // Einmalig: alte Standard-Schrift (100 %) auf die neue Standardgröße 140 % heben
  if (!s.settings.font140) { if (num(s.settings.fontScale, 100) === 100) s.settings.fontScale = 140; s.settings.font140 = true; }
  s.players = (Array.isArray(d.players) ? d.players : []).slice(0, 4).map((p, i) => ({ ...newPlayer(i), ...p }));
  while (s.players.length < 4) s.players.push(newPlayer(s.players.length));
  s.enemies = Array.isArray(d.enemies) ? d.enemies : [];
  s.templates = d.templates && typeof d.templates === 'object' ? d.templates : {};
  s.assign = d.assign && typeof d.assign === 'object' ? d.assign : {};
  s.draft = d.draft && typeof d.draft === 'object' ? d.draft : {};
  s.fight = !!d.fight;
  // Rüstung liegt immer zwischen 0 und 10
  [...s.players, ...s.enemies, ...Object.values(s.templates)].forEach(x => { x.ac = clamp(num(x.ac, 5), 0, 10); });
  // Mana und Aktionspunkte der Helden
  s.players.forEach(p => { p.maxMp = Math.max(0, num(p.maxMp, 10)); p.mp = clamp(num(p.mp, p.maxMp), 0, p.maxMp); p.ap = clamp(num(p.ap, 3), 0, 10); });
  return s;
}

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d && typeof d === 'object') return normalize(d);
  } catch (e) { /* kaputte Daten -> neu anfangen */ }
  return defaults();
}

let S = load();

/* Mehrspieler-Zustand (Details weiter unten im Abschnitt „Mehrspieler“) */
const NET = { role: null, room: null, conns: [], conn: null, code: '', name: '', myId: null, status: '', lastEdit: 0, seen: 0, since: 0 };
let LOCAL = null; // eigene Daten des Spielers, solange er bei einem Spielleiter mitspielt
const LOCAL_KEYS = ['fontScale', 'light', 'sound', 'vibrate', 'fullscreen'];
const SHARED_KEYS = ['playerCount', 'lowHp', 'enemyNumbers', 'skipDown', 'attrNames'];

function save() {
  if (NET.role === 'player') {
    // Spieler: nichts lokal überschreiben (der Spielstand gehört dem Meister),
    // nur den eigenen Charakter an den Meister schicken
    if (LOCAL) { LOCAL_KEYS.forEach(k => { LOCAL.settings[k] = S.settings[k]; }); netSendHero(); }
    return;
  }
  localStorage.setItem(KEY, JSON.stringify(S));
  if (NET.role === 'host') netBroadcastSoon();
}
let selSheet = S.sel || null; // welcher Charakterbogen gerade offen ist

/* ---------- Teilnehmer & Reihenfolge ---------- */
const heroes = () => S.players.slice(0, S.settings.playerCount);
const all = () => [...heroes(), ...S.enemies];
const find = id => all().find(c => c.id === id);
const isEnemy = c => S.enemies.includes(c);
const buzz = ms => { if (S.settings.vibrate && navigator.vibrate) navigator.vibrate(ms); };

function order() {
  return all()
    .map((c, i) => ({ c, i }))
    .sort((a, b) =>
      ((b.c.init ?? -1e9) - (a.c.init ?? -1e9)) ||
      (num(b.c.initBonus) - num(a.c.initBonus)) ||
      (a.i - b.i))
    .map(x => x.c);
}

function changeHp(c, delta) {
  if (delta < 0 && c.temp > 0) {
    const used = Math.min(c.temp, -delta);
    c.temp -= used;
    delta += used;
  }
  c.hp = clamp(c.hp + delta, 0, c.maxHp);
}

function advance(dir) {
  const list = order();
  if (!list.length) return;
  // Besiegte Gegner überspringen (Helden mit 0 LP bleiben dran, z. B. für Todesrettungswürfe)
  const active = c => !(S.settings.skipDown && isEnemy(c) && c.hp <= 0);
  let i = list.findIndex(c => c.id === S.turnId);
  if (i < 0) { S.turnId = (list.find(active) || list[0]).id; return; }
  for (let k = 0; k < list.length; k++) {
    i += dir;
    if (i >= list.length) { i = 0; S.round++; }
    if (i < 0) { i = list.length - 1; S.round = Math.max(1, S.round - 1); }
    if (active(list[i])) break;
  }
  S.turnId = list[i].id;
}

/* ---------- Bausteine ---------- */
function bar(c, tappable = true) {
  const pct = c.maxHp > 0 ? clamp(c.hp / c.maxHp * 100, 0, 100) : 0;
  const tp = c.maxHp > 0 ? clamp((c.temp || 0) / c.maxHp * 100, 0, 100) : 0;
  const cls = c.hp <= 0 ? 'down' : pct <= S.settings.lowHp ? 'bad' : pct <= 50 ? 'warn' : 'good';
  const hidden = isEnemy(c) && !S.settings.enemyNumbers;
  // Nur die aktuellen Lebenspunkte als Zahl
  const label = hidden ? (c.hp <= 0 ? 'besiegt' : '') : String(c.hp);
  return `<div class="bar ${tappable ? 'tap' : ''} ${cls}" role="meter" aria-valuemin="0" aria-valuemax="${c.maxHp}" aria-valuenow="${c.hp}"
      ${tappable ? 'title="Links tippen: −1 LP · Rechts tippen: +1 LP"' : ''}>
    <div class="fill" style="width:${pct}%"></div>${tp ? `<div class="temp" style="width:${tp}%"></div>` : ''}
    <span>${c.hp <= 0 ? pxSkull() : pxHeart(false)}${label}</span></div>`;
}

// Manabalken – funktioniert wie der Lebensbalken, aber blau mit Tropfen
function manaBar(c, tappable = true) {
  if (!(c.maxMp > 0)) return ''; // kein Mana eingestellt → kein Balken
  const pct = c.maxMp > 0 ? clamp(c.mp / c.maxMp * 100, 0, 100) : 0;
  return `<div class="bar mana ${tappable ? 'tap' : ''} ${c.mp <= 0 ? 'empty' : ''}" data-k="mp" role="meter" aria-label="Mana" aria-valuemin="0" aria-valuemax="${c.maxMp}" aria-valuenow="${c.mp}"
      ${tappable ? 'title="Links tippen: −1 Mana · Rechts tippen: +1 Mana"' : ''}>
    <div class="fill" style="width:${pct}%"></div>
    <span>${pxDrop(c.mp <= 0)}${c.mp}</span></div>`;
}

/* ---------- Pixel-Grafiken ---------- */
// Jede Zeile ist eine Pixelreihe; Buchstaben stehen für Farben, "." ist leer.
function pixels(rows, colors, cls = '') {
  let r = '';
  rows.forEach((row, y) => [...row].forEach((ch, x) => {
    if (colors[ch]) r += `<rect x="${x}" y="${y}" width="1.02" height="1.02" fill="${colors[ch]}"/>`;
  }));
  return `<svg class="${cls}" viewBox="0 0 ${rows[0].length} ${rows.length}" shape-rendering="crispEdges" aria-hidden="true">${r}</svg>`;
}

const HEART = ['.RR.RR.', 'RWRRRRR', 'RRRRRRR', '.RRRRR.', '..RRR..', '...R...'];
const HEART_BROKEN = ['.GG.GG.', 'GGG.GGG', 'GG.GGGG', '.GG.GG.', '..G.G..', '...G...'];
const pxHeart = broken => broken
  ? pixels(HEART_BROKEN, { G: '#8a8a94' }, 'pxheart')
  : pixels(HEART, { R: '#e0302a', W: '#ffd6d0' }, 'pxheart');

const SKULL = [
  '.WWWWW.',
  'WWWWWWW',
  'WKKWKKW',
  'WKKWKKW',
  'WWWKWWW',
  '.WWWWW.',
  '.W.W.W.'
];
const pxSkull = () => pixels(SKULL, { W: '#efe3c2', K: '#1a0f0a' }, 'pxheart pxskull');

// Dickes rotes Plus – erscheint beim letzten Klick auf volle Lebenspunkte
const pxPlus = () => pixels([
  '..RRR..',
  '..RWR..',
  'RRRRRRR',
  'RWRRRRR',
  'RRRRRRR',
  '..RRR..',
  '..RRR..'
], { R: '#e3241c', W: '#ff9a8f' }, 'pxheart pxplus');

// Manatropfen (leer = grau) und Funkel-Stern, wenn das Mana voll ist
const DROP = ['...B...', '..BBB..', '.BBBBB.', 'BBWBBBB', 'BWBBBBB', 'BBBBBBD', '.BBBBD.', '..DDD..'];
const pxDrop = empty => pixels(DROP, empty ? { B: '#6d6d7a', W: '#a8a8b4', D: '#4a4a55' } : { B: '#3f8cff', W: '#d4ecff', D: '#1d4fb8' }, 'pxheart pxdrop');
const pxSpark = () => pixels([
  '...C...',
  '...C...',
  '..CWC..',
  'CCWWWCC',
  '..CWC..',
  '...C...',
  '...C...'
], { C: '#5fb4ff', W: '#ffffff' }, 'pxheart pxspark');

// Leere, gesprungene Manaflasche mit Rauchwölkchen – Mana ist alle
const pxFlask = () => pixels([
  '..S....S.',
  '.S..S.S..',
  '...S.....',
  '...KKK...',
  '...KGK...',
  '..KGGGK..',
  '.KG...GK.',
  'KG..W..GK',
  'KG...W.GK',
  'KG.....GK',
  'KGBBBBBGK',
  '.KGGGGGK.',
  '..KKKKK..'
], { K: '#1a1420', G: '#9aa6c0', W: '#e8eef8', B: '#2a4a8a', S: '#8a8a94' }, 'pxheart pxflask');

// Grüner Stern für Aktionspunkte (0–10)
const STAR = [
  '.....KK.....',
  '....KLLK....',
  '....KLGK....',
  '...KLGGGK...',
  'KKKKLGGGKKKK',
  'KLLLGGGGGGDK',
  '.KLGGGGGGDK.',
  '..KGGGGGDK..',
  '..KGGGGGDK..',
  '.KGGGDKGGDK.',
  '.KGGDK.KGDK.',
  'KGDK.....KDK',
  'KKK.......KK'
];
const star = ap => `<span class="star" title="Aktionspunkte ${ap}" aria-label="Aktionspunkte ${ap}">${pixels(STAR, { K: '#0a2410', L: '#b6ff9a', G: '#38b24a', D: '#1d6a2a' })}<b>${ap}</b></span>`;

const SHIELD = [
  'KKKKKKKKKKKK',
  'KHHHHHHHHHBK',
  'KHBBBBBBBBDK',
  'KHBBBBBBBBDK',
  'KHBBBBBBBBDK',
  'KHBBBBBBBBDK',
  'KHBBBBBBBBDK',
  'KHBBBBBBBBDK',
  'KHBBBBBBBBDK',
  '.KHBBBBBBDK.',
  '.KHBBBBBBDK.',
  '..KHBBBBDK..',
  '...KBBBDK...',
  '....KBDK....',
  '.....KK.....'
];
const SHIELD_COLORS = { K: '#0a1430', H: '#8fb4ff', B: '#2f5fc0', D: '#1c3c86' };
const shield = ac => `<span class="shield" title="Rüstung ${ac}" aria-label="Rüstung ${ac}">${pixels(SHIELD, SHIELD_COLORS)}<b>${ac}</b></span>`;

const NAV_ICONS = {
  sword: pixels([
    '.........SS',
    '........SWS',
    '.......SWS.',
    '......SWS..',
    '.....SWS...',
    'G...SWS....',
    'GG.SWS.....',
    '.GGWS......',
    '..BGG......',
    '.B..GG.....',
    'B....G.....'
  ], { S: '#c9ced8', W: '#ffffff', G: '#e8b93c', B: '#7a4a1e' }, 'ico'),
  shield: pixels(SHIELD, SHIELD_COLORS, 'ico'),
  helmet: pixels([
    '.....R.....',
    '...KKRKK...',
    '..KSSSSSK..',
    '.KSWSSSSSK.',
    '.KSSSSSSSK.',
    '.KKKKKKKKK.',
    '.KSDDDDDSK.',
    '.KSSSSSSSK.',
    '.KSSKSKSSK.',
    '..KSSSSSK..',
    '...KKKKK...'
  ], { K: '#1c2028', S: '#c9ced8', W: '#ffffff', D: '#1c2028', R: '#c0302a' }, 'ico'),
  crown: pixels([
    '...........',
    '.....R.....',
    '.G...G...G.',
    '.GG.GGG.GG.',
    '.GGGGGGGGG.',
    '.GRGGBGGRG.',
    '.GGGGGGGGG.',
    '.DDDDDDDDD.',
    '...........'
  ], { G: '#e8b93c', D: '#9a6a14', R: '#c0302a', B: '#3f6ec9' }, 'ico'),
  sliders: pixels([
    '...GG......',
    'BBBGGBBBBBB',
    '...GG......',
    '...........',
    '.......GG..',
    'BBBBBBBGGBB',
    '.......GG..',
    '...........',
    '.GG........',
    'BGGBBBBBBBB',
    '.GG........'
  ], { G: '#e8b93c', B: '#a8916a' }, 'ico')
};
document.querySelectorAll('[data-ico]').forEach(el => {
  const n = el.dataset.ico;
  el.outerHTML = NAV_ICONS[n].replace('class="ico"', `class="ico ico-${n}"${el.hasAttribute('hidden') ? ' hidden' : ''}`);
});

const fld = (label, f, v, type = 'number', extra = '') =>
  `<label>${label}<input type="${type}" ${type === 'number' ? 'inputmode="numeric"' : ''} data-f="${f}" value="${esc(v)}" ${extra}></label>`;

/* ---------- 8-Bit-Sounds ---------- */
let actx = null, noiseBuf = null, lastTap = 0, streak = 0;

// Jeder Ton: [Frequenz, Start (s), Dauer (s), Wellenform, Lautstärke]; 'noise' = Rauschen (Würfel)
const SFX = {
  tab:   [[523, 0, .05], [784, .05, .05], [1047, .1, .07]],
  click: [[880, 0, .03, 'square', .06]],
  tick:  [[1320, 0, .02, 'square', .04]],
  next:  [[659, 0, .06], [988, .07, .11]],
  prev:  [[988, 0, .06], [659, .07, .09]],
  roll:  [['noise', 0, .04], ['noise', .07, .04], ['noise', .14, .04], ['noise', .21, .05], [784, .3, .06], [1175, .37, .12]],
  add:   [[196, 0, .07, 'sawtooth', .07], [147, .08, .12, 'sawtooth', .07]],
  del:   [[440, 0, .05], [330, .06, .05], [220, .12, .1]],
  end:   [[523, 0, .09], [392, .1, .09], [330, .2, .09], [262, .3, .25, 'triangle', .12]],
  rest:  [[523, 0, .07], [659, .08, .07], [784, .16, .07], [1047, .24, .2, 'triangle', .12]],
  open:  [[392, 0, .04], [523, .05, .04], [659, .1, .06]],
  close: [[659, 0, .04], [523, .05, .04], [392, .1, .06]],
  full:  [[1568, 0, .06, 'square', .05], [2093, .06, .45, 'triangle', .14], [3136, .06, .3, 'triangle', .04]],
  // Kampf beginnt: Kriegshorn mit Trommel
  fight: [['noise', 0, .08], [196, 0, .16, 'sawtooth', .07], [262, .17, .16, 'sawtooth', .07], ['noise', .17, .08],
          [392, .34, .5, 'sawtooth', .08], [196, .34, .5, 'square', .04], ['noise', .34, .12], ['noise', .55, .12]],
  // K.O.: absteigende Töne und ein dumpfer Aufprall
  ko:    [[392, 0, .09], [311, .1, .09], [247, .2, .09], [196, .3, .4, 'triangle', .15], [98, .3, .4, 'square', .05], ['noise', .3, .15]],
  join:  [[392, 0, .07], [523, .08, .07], [659, .16, .07], [784, .24, .18, 'triangle', .12]],
  // Mana voll: funkelndes Glitzern nach oben
  mfull: [[1047, 0, .05, 'triangle', .1], [1319, .05, .05, 'triangle', .1], [1568, .1, .05, 'triangle', .1], [2093, .15, .05, 'triangle', .1],
          [2637, .2, .35, 'triangle', .09], [3136, .24, .3, 'sine', .05]],
  // Mana leer: verpuffendes Zischen
  mempty: [['noise', 0, .06], [523, 0, .08, 'triangle', .1], [392, .08, .08, 'triangle', .1], [262, .16, .25, 'triangle', .1], ['noise', .16, .1]]
};

function audio() {
  actx = actx || new (window.AudioContext || window.webkitAudioContext)();
  if (actx.state === 'suspended') actx.resume();
  return actx;
}

function tone(ctx, f, start, dur, type = 'square', vol = .08) {
  const t = ctx.currentTime + start, g = ctx.createGain();
  let src;
  if (f === 'noise') {
    if (!noiseBuf) {
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.1, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      // grobes 8-Bit-Rauschen: Werte in Stufen halten
      for (let i = 0, v = 0; i < d.length; i++) { if (i % 6 === 0) v = Math.random() * 2 - 1; d[i] = v; }
    }
    src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    vol = .12;
  } else {
    src = ctx.createOscillator();
    src.type = type;
    src.frequency.setValueAtTime(f, t);
  }
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.004);
  g.gain.setValueAtTime(vol, t + dur * 0.7);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(g).connect(ctx.destination);
  src.start(t);
  src.stop(t + dur + 0.02);
}

function sfx(name) {
  if (!S.settings.sound || !SFX[name]) return;
  try {
    const ctx = audio();
    SFX[name].forEach(n => tone(ctx, ...n));
  } catch (e) { /* kein Ton möglich */ }
}

// Heilen = Doppel-Blip nach oben, Schaden = nach unten.
// Mit fill (0–1) richtet sich die Tonhöhe nach der Balkenfüllung: leer = tief, voll = hoch (2 Oktaven).
function pop(heal, fill) {
  if (!S.settings.sound) return;
  try {
    const ctx = audio();
    const f = fill == null
      ? (heal ? 660 : 330) * (0.94 + Math.random() * 0.12)
      : 220 * Math.pow(2, clamp(fill, 0, 1) * 2);
    tone(ctx, f, 0, .045);
    tone(ctx, heal ? f * 1.5 : f * 0.7, .04, .05);
  } catch (e) { /* kein Ton möglich */ }
}

// Mana-Klick: weicher, „magischer“ Doppelton (Dreieck), Tonhöhe folgt der Füllung
function manaPop(gain, fill) {
  if (!S.settings.sound) return;
  try {
    const ctx = audio();
    const f = 330 * Math.pow(2, clamp(fill, 0, 1) * 2);
    tone(ctx, f, 0, .06, 'triangle', .14);
    tone(ctx, gain ? f * 2 : f * 0.5, .035, .07, 'triangle', .1);
    if (gain) tone(ctx, f * 3, .06, .04, 'sine', .03);
  } catch (e) { /* kein Ton möglich */ }
}

/* Retro-Fenster für größere Schäden / Heilungen */
function hpDialog(c) {
  const d = document.createElement('div');
  d.className = 'modal';
  d.innerHTML = `<div class="card dlg" role="dialog" aria-label="Lebenspunkte ändern">
    <h3>${esc(c.name)}</h3>
    <p class="hint">Jetzt: ${c.hp} von ${c.maxHp} LP</p>
    <input type="number" inputmode="numeric" id="dlgVal" value="1" min="0" aria-label="Wert">
    <div class="grid3 dlgbtns">
      <button data-dlg="-" class="primary">Schaden</button>
      <button data-dlg="+">Heilen</button>
      <button data-dlg="=">Setzen</button>
    </div>
    <button data-dlg="x" class="wide">Abbrechen</button>
  </div>`;
  document.body.appendChild(d);
  lockNumbers(d);
  d.addEventListener('click', e => {
    const b = e.target.closest('[data-dlg]');
    if (!b && e.target !== d) return;
    const k = b ? b.dataset.dlg : 'x';
    const v = Math.max(0, num(d.querySelector('#dlgVal').value, 0));
    const was = c.hp;
    if (k === '-') { changeHp(c, -v); if (was > 0 && c.hp <= 0) sfx('ko'); else pop(false); buzz(30); }
    else if (k === '+') { changeHp(c, v); pop(true); buzz(30); }
    else if (k === '=') { c.hp = clamp(v, 0, c.maxHp); sfx('click'); }
    else sfx('close');
    d.remove();
    save();
    render();
  });
}

const ACT_SOUND = {
  hpedit: 'open', host: 'join', joinscreen: 'open', back: 'close', rehost: 'open', join: 'open', rejoin: 'open', leave: 'close', unhost: 'end',
  next: 'next', prev: 'prev', roll: 'roll', addEnemy: 'add', delEnemy: 'del', deltpl: 'del',
  end: 'end', heal: 'rest', refill: 'mfull', fightstart: 'click', rollall: 'roll', rollone: 'roll', begin: 'next', install: 'open', reset: 'del'
};

/* „Alle heilen“: Lebenspunkte Klick für Klick auffüllen – reihum, mit Herz, Ton und Plus */
let healing = false;
function healAll() {
  if (healing) return;
  const need = heroes().reduce((s, p) => s + Math.max(0, p.maxHp - p.hp), 0);
  if (!need) { sfx('full'); return; }
  healing = true;
  const delay = clamp(Math.round(3200 / need), 45, 150); // viel zu heilen → schneller klicken
  let i = 0;
  const tick = () => {
    const open = heroes().filter(p => p.hp < p.maxHp);
    if (!open.length || NET.role === 'player') { healing = false; save(); softRender(); return; }
    const p = open[i++ % open.length];
    p.hp = Math.min(p.maxHp, p.hp + 1);
    const full = p.hp >= p.maxHp;
    save();
    const host = document.querySelector(`#main [data-id="${p.id}"]`);
    const barEl = host && host.querySelector('.bar:not(.mana)');
    if (barEl) {
      const r = barEl.getBoundingClientRect();
      barEl.outerHTML = bar(p);
      host.classList.toggle('isdown', p.hp <= 0);
      floatHeart(r.left + r.width * (0.25 + Math.random() * 0.5), r.top + r.height / 2, true, full);
    }
    pop(true, p.hp / p.maxHp);
    if (full) setTimeout(() => sfx('full'), 60);
    buzz(6);
    setTimeout(tick, delay);
  };
  tick();
}

/* „Alle auffüllen“: Mana Klick für Klick auffüllen – reihum, mit Tropfen, Ton und Funkeln */
let refilling = false;
function refillAll() {
  if (refilling) return;
  const withMana = () => heroes().filter(p => p.maxMp > 0);
  const need = withMana().reduce((s, p) => s + Math.max(0, p.maxMp - p.mp), 0);
  if (!need) { sfx('mfull'); return; }
  refilling = true;
  const delay = clamp(Math.round(3200 / need), 45, 150);
  let i = 0;
  const tick = () => {
    const open = withMana().filter(p => p.mp < p.maxMp);
    if (!open.length || NET.role === 'player') { refilling = false; save(); softRender(); return; }
    const p = open[i++ % open.length];
    p.mp = Math.min(p.maxMp, p.mp + 1);
    const full = p.mp >= p.maxMp;
    save();
    const host = document.querySelector(`#main [data-id="${p.id}"]`);
    const barEl = host && host.querySelector('.bar.mana');
    if (barEl) {
      const r = barEl.getBoundingClientRect();
      barEl.outerHTML = manaBar(p);
      floatMana(r.left + r.width * (0.25 + Math.random() * 0.5), r.top + r.height / 2, true, full);
    }
    manaPop(true, p.mp / p.maxMp);
    if (full) setTimeout(() => sfx('mfull'), 60);
    buzz(6);
    setTimeout(tick, delay);
  };
  tick();
}

/* App installieren (Android/Chrome: eigener Dialog · iPhone: Anleitung) */
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; softRender(); });
window.addEventListener('appinstalled', () => { installEvt = null; sfx('rest'); softRender(); });
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function installCard() {
  const installed = matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches || navigator.standalone;
  if (installed) return '';
  let body;
  if (installEvt) {
    body = `<p class="hint left">Dannschn als App auf dieses Gerät holen – mit eigenem Symbol, im Vollbild und auch offline.</p>
      <button data-act="install" class="primary wide">⬇ App installieren</button>`;
  } else if (isIOS) {
    body = `<p class="hint left">So geht's auf dem iPhone/iPad in Safari:<br>
      1. Unten auf <b>Teilen</b> tippen (Quadrat mit Pfeil nach oben)<br>
      2. <b>„Zum Home-Bildschirm“</b> wählen<br>
      3. Oben rechts <b>„Hinzufügen“</b> tippen</p>`;
  } else {
    body = `<p class="hint left">Im Browser-Menü (<b>⋮</b> oben rechts) <b>„App installieren“</b> oder <b>„Zum Startbildschirm hinzufügen“</b> wählen.</p>`;
  }
  return `<div class="card install">
    <div class="installhead"><img src="icon-192.png" alt="" class="appicon"><h3>App installieren</h3></div>
    ${body}
  </div>`;
}

function floatHeart(x, y, heal, full = false) {
  const now = performance.now();
  streak = now - lastTap < 700 ? Math.min(streak + 1, 12) : 0;
  lastTap = now;
  const el = document.createElement('div');
  el.className = 'floatheart' + (full ? ' floatplus' : '');
  el.innerHTML = full ? pxPlus() : pxHeart(!heal);
  // Jedes Herz etwas anders: Größe, Neigung, Drift – bei schnellem Tippen leicht wachsend
  const scale = (full ? 1.5 : 0.75 + Math.random() * 0.5) + streak * 0.04;
  const rot = Math.random() * 44 - 22;
  const dx = Math.random() * 50 - 25;
  el.style.cssText = `left:${x}px;top:${y}px;--s:${scale.toFixed(2)};--r:${rot.toFixed(0)}deg;--dx:${dx.toFixed(0)}px`;
  document.body.appendChild(el);
  el.addEventListener('animationend', () => el.remove());
}

/* ---------- Zahlenfelder: links −1, rechts +1, Mitte = tippen ---------- */
const isNumInput = el => el && el.tagName === 'INPUT' && el.type === 'number' && !el.disabled;
// Zahlenfelder öffnen nie die Handy-Tastatur – sie werden nur über links/rechts gedrückt
function lockNumbers(root = document) {
  root.querySelectorAll('input[type=number]').forEach(i => { i.readOnly = true; i.inputMode = 'none'; i.tabIndex = -1; });
}

// Linke Hälfte = −1, rechte Hälfte = +1
function zoneOf(input, x) {
  const r = input.getBoundingClientRect();
  return x < r.left + r.width / 2 ? -1 : 1;
}

function floatText(x, y, txt, plus) {
  const el = document.createElement('div');
  el.className = 'floattext' + (plus ? '' : ' minus');
  el.textContent = txt;
  el.style.cssText = `left:${x}px;top:${y}px;--s:${(0.9 + Math.random() * 0.3).toFixed(2)};--r:${(Math.random() * 20 - 10).toFixed(0)}deg;--dx:${(Math.random() * 30 - 15).toFixed(0)}px`;
  document.body.appendChild(el);
  el.addEventListener('animationend', () => el.remove());
}

function stepInput(input, dir, x, y) {
  let v = num(input.value, 0) + dir;
  if (input.min !== '') v = Math.max(num(input.min), v);
  if (input.max !== '') v = Math.min(num(input.max), v);
  input.value = v;
  input.classList.remove('stepped'); void input.offsetWidth; input.classList.add('stepped');
  floatText(x, y, dir > 0 ? '+1' : '-1', dir > 0);
  pop(dir > 0);
  buzz(8);
  updateDraft(input);
  // Felder aus Charakterbogen/Kampf übernehmen und speichern
  if (input.dataset.f || input.dataset.s) input.dispatchEvent(new Event('change', { bubbles: true }));
}

/* Tippen oder Wischen? Ein Tipp zählt erst beim Loslassen – und nur, wenn der Finger
   kaum gewandert ist und die Seite nicht gerade scrollt. So löst Scrollen nie aus Versehen etwas aus. */
const TAP_SLOP = 10;          // so viele Pixel darf der Finger wackeln
let press = null, lastScroll = 0, lastStep = 0;
window.addEventListener('scroll', () => { lastScroll = performance.now(); press = null; }, { passive: true });
const scrolling = () => performance.now() - lastScroll < 150; // Tipp zum Anhalten des Schwungs zählt nicht
document.addEventListener('pointerdown', e => {
  press = { x: e.clientX, y: e.clientY, id: e.pointerId, ok: !scrolling() };
}, true);
document.addEventListener('pointermove', e => {
  if (press && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) > TAP_SLOP) press = null;
}, true);
document.addEventListener('pointercancel', () => { press = null; }, true); // Browser hat das Scrollen übernommen
const wasTap = e => !!press && press.ok && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= TAP_SLOP;

/* Zahlenfelder selbst sind „unberührbar“ (pointer-events: none) – so lässt sich nichts markieren
   und keine Tastatur öffnet sich. Wo getippt wurde, findet numAt() über die Position heraus. */
function numAt(x, y, target) {
  if (!target || !target.closest || !target.closest('#main, .modal')) return null;
  for (const el of document.querySelectorAll('input[type=number]')) {
    if (!isNumInput(el)) continue;
    const r = el.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return el;
  }
  return null;
}

/* Gedrückt halten (ohne Wischen): nach kurzer Pause zählt es weiter – erst langsam, dann immer schneller */
const HOLD_DELAY = 400, HOLD_SLOW = 180, HOLD_FAST = 45;
let hold = null;
function stopHold() { if (hold) { clearTimeout(hold.timer); hold = null; } }
document.addEventListener('pointerdown', e => {
  stopHold();
  const t = numAt(e.clientX, e.clientY, e.target);
  if (!t || scrolling()) return;
  const id = t.closest('[data-id]')?.dataset.id, f = t.dataset.f, i = t.dataset.i, tid = t.id;
  // Das Feld kann beim Neuzeichnen ersetzt werden → jedes Mal frisch suchen
  const field = () => tid ? document.getElementById(tid)
    : document.querySelector((id ? `[data-id="${id}"] ` : '') + `[data-f="${f}"]` + (i != null ? `[data-i="${i}"]` : '')) || t;
  hold = { x: e.clientX, y: e.clientY, dir: zoneOf(t, e.clientX), steps: 0, field };
  const tick = () => {
    if (!hold || !press) return stopHold();          // gewischt oder abgebrochen
    const el = hold.field();
    if (!el || !el.isConnected) return stopHold();
    hold.steps++;
    stepInput(el, hold.dir, hold.x, hold.y);
    // je länger gehalten, desto schneller (nach ~1,5 s volle Geschwindigkeit)
    hold.timer = setTimeout(tick, Math.max(HOLD_FAST, HOLD_SLOW - hold.steps * 15));
  };
  hold.timer = setTimeout(tick, HOLD_DELAY);
});
document.addEventListener('pointercancel', stopHold, true);
window.addEventListener('scroll', stopHold, { passive: true });
document.addEventListener('pointerup', e => {
  const h = hold;
  stopHold();
  if (!h) return;
  if (h.steps === 0 && wasTap(e)) stepInput(h.field(), h.dir, e.clientX, e.clientY); // kurzer Tipp = ein Schritt
});
// Auf Zahlenfeldern: kein Markieren, kein Kontextmenü, keine Lupe
const onNum = e => { const p = e.changedTouches ? e.changedTouches[0] : e; return p && numAt(p.clientX, p.clientY, e.target); };
document.addEventListener('touchend', e => { if (onNum(e)) e.preventDefault(); }, { passive: false });
document.addEventListener('contextmenu', e => { if (onNum(e)) e.preventDefault(); });
document.addEventListener('focusin', e => { if (isNumInput(e.target)) e.target.blur(); }); // Klick aufs Etikett fokussiert sonst das Feld
document.addEventListener('mousedown', e => { if (numAt(e.clientX, e.clientY, e.target)) e.preventDefault(); });
document.addEventListener('selectstart', e => { if (!(e.target.closest && e.target.closest('input:not([type=number]), textarea'))) e.preventDefault(); });


// Totenkopf, der beim K.O. langsam aufsteigt
function floatSkull(x, y) {
  const el = document.createElement('div');
  el.className = 'floatheart floatskull';
  el.innerHTML = pxSkull();
  el.style.cssText = `left:${x}px;top:${y}px;--s:1.5;--r:${(Math.random() * 16 - 8).toFixed(0)}deg;--dx:0px`;
  document.body.appendChild(el);
  el.addEventListener('animationend', () => el.remove());
}

// Schwebendes Mana-Symbol: Tropfen (grau beim Verbrauch) oder Funkel-Stern bei voll
function floatMana(x, y, gain, full) {
  const el = document.createElement('div');
  el.className = 'floatheart floatmana' + (full ? ' floatplus' : '');
  el.innerHTML = full ? pxSpark() : pxDrop(!gain);
  const scale = (full ? 1.6 : 0.75 + Math.random() * 0.5);
  el.style.cssText = `left:${x}px;top:${y}px;--s:${scale.toFixed(2)};--r:${(Math.random() * 30 - 15).toFixed(0)}deg;--dx:${(Math.random() * 40 - 20).toFixed(0)}px`;
  document.body.appendChild(el);
  el.addEventListener('animationend', () => el.remove());
}

function floatFlask(x, y) {
  const el = document.createElement('div');
  el.className = 'floatheart floatskull floatflask';
  el.innerHTML = pxFlask();
  el.style.cssText = `left:${x}px;top:${y}px;--s:1.5;--r:${(Math.random() * 16 - 8).toFixed(0)}deg;--dx:0px`;
  document.body.appendChild(el);
  el.addEventListener('animationend', () => el.remove());
}

function tapMana(barEl, host, c, x, y, gain) {
  const before = c.mp;
  c.mp = clamp(c.mp + (gain ? 1 : -1), 0, c.maxMp);
  save();
  barEl.outerHTML = manaBar(c);
  const nowFull = gain && before < c.maxMp && c.mp >= c.maxMp;
  floatMana(x, y, gain, nowFull);
  manaPop(gain, c.maxMp > 0 ? c.mp / c.maxMp : 0);
  if (nowFull) setTimeout(() => sfx('mfull'), 80);
  if (!gain && before > 0 && c.mp <= 0) { floatFlask(x, y); setTimeout(() => sfx('mempty'), 80); }
  buzz(8);
}

function tapBar(barEl, e) {
  const host = barEl.closest('[data-id]');
  const c = host && find(host.dataset.id);
  if (!c) return;
  const r = barEl.getBoundingClientRect();
  const x = e.clientX || r.left + r.width / 2, y = e.clientY || r.top + r.height / 2;
  const heal = x > r.left + r.width / 2;
  if (barEl.dataset.k === 'mp') return tapMana(barEl, host, c, x, y, heal);
  const before = c.hp;
  changeHp(c, heal ? 1 : -1);
  save();
  barEl.outerHTML = bar(c); // nur den Balken neu zeichnen – schnell und ohne Flackern
  host.classList.toggle('isdown', c.hp <= 0);
  const nowFull = heal && before < c.maxHp && c.hp >= c.maxHp;
  floatHeart(x, y, heal, nowFull); // beim letzten Klick auf voll: dickes rotes Plus
  pop(heal, c.maxHp > 0 ? c.hp / c.maxHp : 0);
  if (nowFull) setTimeout(() => sfx('full'), 90); // Pling: Balken voll!
  if (!heal && before > 0 && c.hp <= 0) { floatSkull(x, y); setTimeout(() => sfx('ko'), 90); buzz([60, 40, 120]); return; } // K.O.!
  buzz(8);
}

/* ---------- Ansichten ---------- */
function combCard(c, current) {
  const e = isEnemy(c);
  const ro = NET.role === 'player';          // Spieler sehen den Kampf nur an …
  const mine = ro && c.id === NET.myId;      // … außer ihren eigenen Helden
  return `<div class="card comb ${e ? 'enemy' : 'hero'} ${current ? 'current' : ''} ${c.hp <= 0 ? 'isdown' : ''} ${mine ? 'mine' : ''}" data-id="${c.id}">
    <div class="head">
      ${ro ? `<div class="init ro">${c.init ?? '–'}</div>`
           : `<input class="init" type="number" inputmode="numeric" data-f="init" value="${c.init ?? ''}" placeholder="Ini" aria-label="Initiative">`}
      <div class="title"><b>${esc(c.name)}</b><small>${e ? 'Gegner' : esc(c.cls || 'Held')} · Ini ${c.initBonus >= 0 ? '+' : ''}${c.initBonus}</small></div>
      ${shield(c.ac)}${e ? '' : star(c.ap)}
      ${!ro && S.fight && !S.turnId ? '<button class="icon" data-act="rollone" aria-label="Initiative würfeln">🎲</button>'
        : !ro || mine ? '<button class="icon" data-act="hpedit" aria-label="LP-Wert eingeben">±</button>' : ''}
      ${e && !ro ? '<button class="icon" data-act="delEnemy" aria-label="Gegner entfernen">✕</button>' : ''}
    </div>
    ${bar(c, !ro || mine)}
    ${e ? '' : manaBar(c, !ro || mine)}
  </div>`;
}

function viewKampf() {
  const list = order();
  const tpl = Object.entries(S.templates);
  if (NET.role === 'player') {
    return `<section class="toolbar"><div class="round">Runde <b>${S.round}</b></div></section>
      <div class="list">${list.map(c => combCard(c, c.id === S.turnId)).join('') || '<p class="empty">Noch keine Daten vom Spielleiter.</p>'}</div>`;
  }
  const dr = S.draft || {};
  const dv = (k, def) => esc(dr[k] ?? def);
  return `
  <section class="toolbar">
    <div class="round">Runde <b>${S.round}</b></div>
    <button data-act="prev" aria-label="Vorheriger Zug">◀</button>
    <button data-act="next" class="primary">Nächster Zug ▶</button>
  </section>
  ${!S.fight ? `<div class="row gap"><button data-act="fightstart" class="primary fightbtn">⚔ Kampf starten!</button></div>
      <p class="hint">Holt alle Spieler in den Kampf. Danach verteilst du die Initiative.</p>`
    : !S.turnId ? `<div class="card initphase">
        <h3>Initiative verteilen</h3>
        <p class="hint left">Zahl links in jede Karte tippen oder würfeln lassen (W20 + Bonus).</p>
        <div class="row gap"><button data-act="rollall">🎲 Alle würfeln</button><button data-act="rollall" data-missing="1">🎲 Fehlende</button></div>
        <button data-act="begin" class="primary wide fightbtn">▶ Los geht's!</button>
      </div>`
    : `<div class="row gap"><button data-act="roll">Neu würfeln</button><button data-act="end" class="danger">Kampf beenden</button></div>`}
  <div class="list">${list.map(c => combCard(c, c.id === S.turnId)).join('') || '<p class="empty">Keine Teilnehmer.</p>'}</div>

  <h2>Gegner hinzufügen</h2>
  <div class="card">
    <label>Name<input id="eName" placeholder="z. B. Goblin" autocomplete="off" value="${dv('eName', '')}"></label>
    <div class="grid4">
      <label>LP<input id="eHp" type="number" inputmode="numeric" value="${dv('eHp', 10)}" min="1"></label>
      <label>Rüstung<input id="eAc" type="number" inputmode="numeric" value="${dv('eAc', 5)}" min="0" max="10"></label>
      <label>Init-Bonus<input id="eIni" type="number" inputmode="numeric" value="${dv('eIni', 0)}"></label>
      <label>Anzahl<input id="eN" type="number" inputmode="numeric" value="${dv('eN', 1)}" min="1" max="20"></label>
    </div>
    <button data-act="addEnemy" class="primary wide">+ Hinzufügen</button>
    ${tpl.length ? `<div class="chips">${tpl.map(([n, t]) => `<span class="chip">
        <button data-act="tpl" data-n="${esc(n)}">${esc(n)} <small>${t.hp} LP · RK ${t.ac}</small></button>
        <button data-act="deltpl" data-n="${esc(n)}" aria-label="Vorlage ${esc(n)} löschen">✕</button></span>`).join('')}</div>
      <p class="hint">Gespeicherte Gegner antippen, um sie ins Formular zu übernehmen.</p>` : ''}
  </div>`;
}

function heroTile(p, mine = false) {
  const owner = NET.role === 'host' ? NET.conns.find(x => x.heroId === p.id) : null;
  const own = NET.role === 'player' && p.id === NET.myId;
  const edit = NET.role !== 'player' || own; // Spieler ändern nur ihren eigenen Helden
  return `<div class="card hero tile ${mine ? 'mine' : ''} ${own && !mine ? 'own' : ''} ${p.id === selSheet && !mine ? 'sel' : ''} ${p.hp <= 0 ? 'isdown' : ''}" data-id="${p.id}">
    <div class="head" ${mine ? '' : 'data-act="sheet" role="button" aria-label="Charakterbogen öffnen"'}>
      <div class="title"><b>${esc(p.name)}</b><small>${esc(p.cls || 'Klasse ?')} · St. ${p.level}</small>
        ${owner ? `<small class="owner">◆ ${esc(owner.name)}</small>` : ''}</div>
      <div class="badges">${shield(p.ac)}${star(p.ap)}</div>
    </div>
    ${bar(p, edit)}
    ${manaBar(p, edit)}
  </div>`;
}

function heroSheet(p, mine = false) {
  const names = S.settings.attrNames;
  const L = NET.role === 'player' ? ' disabled' : ''; // nur der Meister legt Werte fest
  return `<div class="card hero sheet" data-id="${p.id}">
    <div class="head"><h3>Charakterbogen</h3>${mine ? '' : '<button class="icon" data-act="sheet" aria-label="Bogen schließen">✕</button>'}</div>
    <div class="grid2">
      ${fld('Name', 'name', p.name, 'text', L)}${fld('Klasse / Volk', 'cls', p.cls, 'text', L)}
      ${fld('Stufe', 'level', p.level, 'number', 'min="1"' + L)}${fld('Rüstung', 'ac', p.ac, 'number', 'min="0" max="10"' + L)}
      ${fld('LP maximal', 'maxHp', p.maxHp, 'number', 'min="1"' + L)}${fld('Mana maximal', 'maxMp', p.maxMp, 'number', 'min="0"' + L)}
      ${fld('Aktionspunkte', 'ap', p.ap, 'number', 'min="0" max="10"' + L)}
      ${fld('Initiative-Bonus', 'initBonus', p.initBonus, 'number', L)}
    </div>
    <div class="attrs">${names.map((a, i) => `<label class="attr"><span>${esc(a)}</span>
      <input type="number" inputmode="numeric" data-f="attr" data-i="${i}" value="${p.attrs[i] ?? 10}"${L} aria-label="${esc(a)}"></label>`).join('')}</div>
    <label>Notizen, Ausrüstung, Zauber …<textarea data-f="notes" rows="6"${L}>${esc(p.notes)}</textarea></label>
  </div>`;
}

function viewHelden() {
  const hs = heroes();
  const open = hs.find(p => p.id === selSheet);
  return `${NET.role === 'player' ? '' : '<div class="row gap"><button data-act="heal" class="primary healbtn">♥ Alle heilen</button><button data-act="refill" class="healbtn manabtn">✦ Alle auffüllen</button></div>'}
    <div class="heroes">${hs.map(p => heroTile(p)).join('')}</div>
    ${open ? heroSheet(open) : ''}`;
}

function viewRegler() {
  const s = S.settings;
  const rng = (l, k, min, max, unit = '') => `<label class="range">${l} <b id="v_${k}">${s[k]}${unit}</b>
    <input type="range" min="${min}" max="${max}" data-s="${k}" data-unit="${unit}" value="${s[k]}"></label>`;
  const tog = (l, k) => `<label class="toggle"><span>${l}</span><input type="checkbox" data-s="${k}" ${s[k] ? 'checked' : ''}></label>`;
  if (NET.role === 'player') {
    return `<div class="card">${rng('Schriftgröße', 'fontScale', 80, 140, '%')}</div>
      <div class="card">${tog('Helles Design', 'light')}${tog('Vollbild', 'fullscreen')}${tog('Klick-Sound', 'sound')}${tog('Vibration beim Tippen', 'vibrate')}</div>
      <p class="hint">Die übrigen Regler stellt der Spielleiter ein.</p>
      ${installCard()}`;
  }
  return `${installCard()}
  <div class="card">
    ${rng('Anzahl Spieler', 'playerCount', 1, 4)}
    ${rng('Schriftgröße', 'fontScale', 80, 140, '%')}
    ${rng('Rot ab wenig LP', 'lowHp', 10, 50, '%')}
  </div>
  <div class="card">
    ${tog('Helles Design', 'light')}
    ${tog('Vollbild', 'fullscreen')}
    ${tog('Gegner-LP als Zahl zeigen', 'enemyNumbers')}
    ${tog('Besiegte Gegner beim Zug überspringen', 'skipDown')}
    ${tog('Klick-Sound', 'sound')}
    ${tog('Vibration beim Tippen', 'vibrate')}
  </div>
  <div class="card"><h3>Namen der Attribute</h3>
    <div class="grid3">${s.attrNames.map((a, i) => `<input data-s="attrName" data-i="${i}" value="${esc(a)}" aria-label="Attribut ${i + 1}">`).join('')}</div>
  </div>
  <div class="card"><h3>Daten</h3>
    <div class="row gap wrap">
      <button data-act="export">Sichern</button>
      <label class="btn">Laden<input type="file" id="imp" accept="application/json,.json" hidden></label>
      <button data-act="reset" class="danger">Alles löschen</button>
    </div>
    <p class="hint">Alles wird automatisch auf diesem Gerät gespeichert.</p>
  </div>`;
}

/* ---------- Darstellung ---------- */
function applySettings() {
  const s = S.settings, root = document.documentElement;
  root.style.fontSize = s.fontScale + '%';
  root.classList.toggle('light', !!s.light);
  document.querySelector('meta[name=theme-color]').content = s.light ? '#3b2a14' : '#0b0806';
}

function render() {
  // Fokus merken, damit das Weitertippen nach einem Neuzeichnen nicht abbricht
  const a = document.activeElement;
  let sel = null;
  if (a && a.dataset && a.dataset.f) {
    const host = a.closest('[data-id]');
    if (host) sel = `[data-id="${host.dataset.id}"] [data-f="${a.dataset.f}"]` + (a.dataset.i ? `[data-i="${a.dataset.i}"]` : '');
  }
  applySettings();
  // Kein Spiel? → Startbildschirm. Spieler ohne Charakter? → Warteraum.
  const gate = !NET.role ? viewStart : NET.role === 'player' && !NET.myId ? viewWait : null;
  document.body.classList.toggle('start', !!gate);
  if (gate) { $('#main').innerHTML = gate(); lockNumbers(); return; }
  const player = NET.role === 'player', master = NET.role === 'host';
  if (player && S.tab === 'kampf' && !S.fight) S.tab = 'held'; // … und den Kampf nur, solange er läuft
  if (S.tab === 'einst') S.tab = 'held'; // Regler gibt es nur noch im Meister-Bildschirm
  const view = { kampf: viewKampf, helden: viewHelden, held: viewHeld }[S.tab] || viewKampf;
  $('#main').innerHTML = view();
  document.querySelectorAll('nav button').forEach(b => {
    b.classList.toggle('on', b.dataset.tab === S.tab);
    b.hidden = player && b.dataset.tab === 'kampf' && !S.fight;
    b.classList.toggle('fighting', b.dataset.tab === 'kampf' && !!S.fight);
  });
  // Der Spielleiter hat „Meister“ statt „Mein Held“
  const heldBtn = document.querySelector('nav [data-tab=held]');
  heldBtn.querySelector('.lbl').textContent = master ? 'Meister' : 'Mein Held';
  heldBtn.querySelector('.ico-helmet').toggleAttribute('hidden', master);
  heldBtn.querySelector('.ico-crown').toggleAttribute('hidden', !master);
  lockNumbers();
  if (sel) { const el = document.querySelector(sel); if (el && !isNumInput(el)) el.focus(); }
}

/* ---------- Aktionen ---------- */
const actions = {
  host() { S.tab = 'held'; hostGame(); return 'keep'; },
  joinscreen() { startScreen = 'join'; NET.status = ''; },
  back() { startScreen = null; NET.status = ''; },
  rehost() { hostGame(NET.code, true); return 'keep'; },
  join() {
    const name = $('#jName').value.trim();
    localStorage.setItem('dannschn-name', name);
    joinGame($('#jCode').value, name);
    return 'keep';
  },
  rejoin() { joinRetries = 0; joinGame(NET.code, NET.name); return 'keep'; },
  leave() { if (NET.myId && !confirm('Spiel verlassen?')) return 'keep'; netStop(); startScreen = null; S.tab = 'held'; },
  unhost() { if (!confirm('Hosting beenden? Alle Spieler werden getrennt.')) return 'keep'; netStop(); startScreen = null; },
  assign(_, b) { const p = NET.conns[+b.dataset.p]; if (p) assignHero(p, b.dataset.hero); },
  sheet(c) {
    selSheet = selSheet === c.id ? null : c.id;
    S.sel = selSheet;
    if (selSheet) setTimeout(() => document.querySelector('.sheet')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  },
  hpedit(c) { hpDialog(c); return 'keep'; },
  // Kampf starten: alle Spieler springen auf „Kampf“, dann verteilt der Meister die Initiative
  fightstart() {
    if (NET.role === 'player') return 'keep';
    all().forEach(c => { c.init = null; });
    S.round = 1;
    S.turnId = null;
    S.fight = true;
    S.tab = 'kampf';
    window.scrollTo(0, 0);
    setTimeout(() => sfx('fight'), 120);
    buzz([80, 60, 80, 60, 200]);
  },
  // Initiative-Phase: alle (oder nur die noch fehlenden) würfeln
  rollall(_, b) {
    const onlyMissing = b.dataset.missing === '1';
    all().forEach(c => { if (!onlyMissing || c.init == null) c.init = d20() + num(c.initBonus); });
    buzz(30);
  },
  rollone(c) { c.init = d20() + num(c.initBonus); buzz(15); },
  begin() {
    all().forEach(c => { if (c.init == null) c.init = d20() + num(c.initBonus); }); // wer noch keine hat, würfelt automatisch
    S.round = 1;
    S.turnId = null;
    advance(1);
    buzz([60, 40, 120]);
  },
  roll() {
    if (S.fight && !confirm('Initiative für alle neu würfeln und bei Runde 1 beginnen?')) return;
    const starting = !S.fight;
    all().forEach(c => { c.init = d20() + num(c.initBonus); });
    S.round = 1;
    S.turnId = null;
    S.fight = true; // Kampf läuft – Spieler-Bildschirme springen auf „Kampf“
    advance(1);
    if (starting) setTimeout(() => sfx('fight'), 450);
    buzz(starting ? [80, 60, 80, 60, 200] : 40);
  },
  next() { advance(1); buzz(15); },
  prev() { advance(-1); },
  end() {
    if (!confirm('Kampf beenden? Alle Gegner werden entfernt, die LP der Helden bleiben.')) return;
    S.enemies = [];
    S.players.forEach(p => { p.init = null; });
    S.round = 1;
    S.turnId = null;
    S.fight = false;
  },
  addEnemy() {
    const name = $('#eName').value.trim() || 'Gegner';
    const hp = Math.max(1, num($('#eHp').value, 10));
    const ac = clamp(num($('#eAc').value, 5), 0, 10);
    const initBonus = num($('#eIni').value, 0);
    const n = clamp(num($('#eN').value, 1), 1, 20);
    const existing = S.enemies.filter(e => e.name === name || e.name.startsWith(name + ' ')).length;
    for (let k = 0; k < n; k++) {
      const label = n > 1 || existing ? `${name} ${existing + k + 1}` : name;
      S.enemies.push({
        id: uid(), name: label, hp, maxHp: hp, temp: 0, ac, initBonus,
        init: S.turnId ? d20() + initBonus : null
      });
    }
    S.templates[name] = { hp, ac, initBonus };
    S.draft = { ...S.draft, eName: '', eN: 1 };
    buzz(20);
  },
  tpl(_, b) {
    const t = S.templates[b.dataset.n];
    if (!t) return;
    S.draft = { ...S.draft, eName: b.dataset.n, eHp: t.hp, eAc: t.ac, eIni: t.initBonus };
  },
  deltpl(_, b) { delete S.templates[b.dataset.n]; },
  delEnemy(c) {
    if (S.turnId === c.id) advance(1);
    S.enemies = S.enemies.filter(e => e !== c);
    if (S.turnId === c.id) S.turnId = null;
  },
  refill() {
    if (NET.role === 'player') return 'keep'; // nur der Meister
    S.tab = 'helden';
    setTimeout(refillAll, 120);
  },
  heal() {
    if (NET.role === 'player') return 'keep'; // nur der Meister
    S.tab = 'helden'; // Gruppe zeigen, damit man das Auffüllen sieht
    setTimeout(healAll, 120);
  },
  install() {
    if (!installEvt) return 'keep';
    installEvt.prompt();
    installEvt.userChoice.finally(() => { installEvt = null; softRender(); });
    return 'keep';
  },
  export() {
    const blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `dannschn-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    return 'keep';
  },
  reset() {
    if (!confirm('Wirklich ALLES löschen (Helden, Gegner, Vorlagen, Regler)?')) return;
    const tab = S.tab;
    S = defaults();
    S.tab = tab;
  }
};

document.addEventListener('click', e => {
  const barEl = e.target.closest('.bar.tap');
  if (barEl) { if (e.detail === 0 || wasTap(e)) tapBar(barEl, e); return; } // Wischen über den Balken zählt nicht
  const b = e.target.closest('[data-act],[data-tab]');
  if (!b) return;
  if (b.dataset.tab) {
    sfx(b.dataset.tab === S.tab ? 'click' : 'tab');
    S.tab = b.dataset.tab;
    save(); render(); window.scrollTo(0, 0);
    return;
  }
  const host = b.closest('[data-id]');
  const c = host ? find(host.dataset.id) : null;
  const fn = actions[b.dataset.act];
  if (!fn || (host && !c)) return;
  const act = b.dataset.act;
  sfx(act === 'sheet' ? (selSheet === c.id ? 'close' : 'open') : ACT_SOUND[act] || 'click');
  const r = fn(c, b);
  save();
  if (r !== 'keep') render();
});

/* Eingaben in Karten (Initiative, Charakterbogen) */
const NUM_FIELDS = ['level', 'hp', 'maxHp', 'temp', 'mp', 'maxMp', 'ap', 'ac', 'initBonus'];
const TEXT_FIELDS = ['name', 'cls', 'notes'];

function setField(t) {
  const host = t.closest('[data-id]');
  const c = host && find(host.dataset.id);
  if (!c) return null;
  const f = t.dataset.f;
  if (f === 'attr') c.attrs[+t.dataset.i] = num(t.value, 10);
  else if (f === 'init') c.init = t.value === '' ? null : num(t.value);
  else if (NUM_FIELDS.includes(f)) c[f] = num(t.value, 0);
  else c[f] = t.value;
  if (f === 'maxHp') { c.maxHp = Math.max(1, c.maxHp); c.hp = Math.min(c.hp, c.maxHp); }
  if (f === 'hp') c.hp = clamp(c.hp, 0, c.maxHp);
  if (f === 'temp') c.temp = Math.max(0, c.temp);
  if (f === 'ac') c.ac = clamp(c.ac, 0, 10);
  if (f === 'ap') c.ap = clamp(c.ap, 0, 10);
  if (f === 'maxMp') { c.maxMp = Math.max(0, c.maxMp); c.mp = Math.min(c.mp, c.maxMp); }
  if (f === 'mp') c.mp = clamp(c.mp, 0, c.maxMp);
  if (f === 'name' && !c.name.trim()) c.name = 'Ohne Namen';
  return f;
}

function setSetting(t) {
  const k = t.dataset.s, s = S.settings;
  if (k === 'attrName') s.attrNames[+t.dataset.i] = t.value.trim() || DEF_ATTRS[+t.dataset.i];
  else if (t.type === 'checkbox') { s[k] = t.checked; sfx(t.checked ? 'open' : 'close'); }
  else {
    if (String(s[k]) !== t.value) sfx('tick'); // jede Raste am Regler klickt
    s[k] = num(t.value);
    const l = document.getElementById('v_' + k);
    if (l) l.textContent = t.value + (t.dataset.unit || '');
  }
  if (k === 'playerCount' && S.turnId && !find(S.turnId)) S.turnId = null;
  applySettings();
  save();
}

document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.s && t.type === 'range') return setSetting(t);
  // Text sofort sichern (ohne Neuzeichnen), damit nichts verloren geht
  if (TEXT_FIELDS.includes(t.dataset.f)) { setField(t); save(); }
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'imp') return importFile(t.files[0]);
  if (t.dataset.s) return setSetting(t);
  if (!t.dataset.f) return;
  const f = setField(t);
  save();
  if (f && f !== 'notes') setTimeout(render, 0);
});

function importFile(file) {
  if (!file) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      const d = JSON.parse(r.result);
      if (!d || !Array.isArray(d.players)) throw new Error('Keine Dannschn-Datei');
      if (!confirm('Gespeicherte Daten durch diese Datei ersetzen?')) return;
      S = normalize(d);
      S.tab = 'held';
      save(); render();
      alert('Daten geladen.');
    } catch (err) {
      alert('Die Datei konnte nicht gelesen werden: ' + err.message);
    }
  };
  r.readAsText(file);
}

/* =====================================================================
   Mehrspieler: Der Spielleiter hostet, bis zu 4 Spieler treten per Code bei.
   Die Geräte verbinden sich direkt (Peer-to-Peer, WebRTC über PeerJS).
   Der Spielleiter ist die „Wahrheit“: er schickt den Spielstand an alle,
   Spieler schicken nur Änderungen an ihrem eigenen Charakter zurück.
   ===================================================================== */
// Verbindungsaufbau über mehrere öffentliche Nostr-Relais gleichzeitig (Trystero).
// Fällt eines aus, laufen die anderen weiter – kein einzelner Server, der überlastet sein kann.
// Danach sind die Handys direkt verbunden (WebRTC); TURN hilft bei schwierigen Mobilfunknetzen.
const NET_LIB = 'https://cdn.jsdelivr.net/npm/trystero@0.22.0/src/nostr.js/+esm';
const APP_ID = 'dannschn-rpg-riodrah';
const TURN = [{ urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' }];
const NET_KEY = 'dannschn-net';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const HERO_FIELDS = ['name', 'cls', 'level', 'hp', 'maxHp', 'temp', 'mp', 'maxMp', 'ap', 'ac', 'initBonus', 'attrs', 'notes'];
const newCode = () => Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
let netLib = null, joinRetries = 0, retryTimer = null, beatTimer = null;
const DEVICE = localStorage.getItem('dannschn-dev') || (() => { const d = uid() + uid(); localStorage.setItem('dannschn-dev', d); return d; })();
const PING_MS = 4000, DEAD_MS = 15000, SEARCH_MS = 20000;

function loadNet() {
  if (!netLib) netLib = import(NET_LIB).catch(() => { netLib = null; throw new Error('Mehrspieler braucht Internet – bitte Verbindung prüfen.'); });
  return netLib;
}

// Ein Spieltisch = ein Raum mit dem Code als Namen
function openRoom(lib, code) {
  const room = lib.joinRoom({ appId: APP_ID, turnConfig: TURN }, 'tisch-' + code.toLowerCase());
  const [send, get] = room.makeAction('m');
  return { room, send, get };
}
// Kleine „Leitung“ zu genau einem Gegenüber
function link(r, pid) {
  return { pid, open: true, send(d) { if (this.open && NET.room === r) r.send(d, pid).catch(() => {}); }, close() { this.open = false; } };
}

function netStatus(msg) { NET.status = msg; softRender(); }
function rememberNet() {
  const v = JSON.stringify({ role: NET.role, code: NET.code, name: NET.name });
  if (NET.role) { sessionStorage.setItem(NET_KEY, v); localStorage.setItem(NET_KEY, v); }
  else { sessionStorage.removeItem(NET_KEY); localStorage.removeItem(NET_KEY); }
}
function retryLater(fn, ms) { clearTimeout(retryTimer); retryTimer = setTimeout(fn, ms); }

function netStop(keepRemembered) {
  clearTimeout(retryTimer);
  clearInterval(beatTimer);
  try { NET.room && NET.room.room.leave(); } catch (e) { /* egal */ }
  if (NET.role === 'player' && LOCAL) { S = LOCAL; LOCAL = null; selSheet = S.sel || null; }
  Object.assign(NET, { role: null, room: null, conns: [], conn: null, myId: null, status: '' });
  if (!keepRemembered) { sessionStorage.removeItem(NET_KEY); localStorage.removeItem(NET_KEY); }
}

// Herzschlag: Meister pingt alle 4 s. Wer 15 s nichts hört, gilt als getrennt.
function startBeat() {
  clearInterval(beatTimer);
  beatTimer = setInterval(() => {
    const now = Date.now();
    if (NET.role === 'host') {
      NET.conns.slice().forEach(p => { if (now - p.seen > DEAD_MS) dropConn(p); else p.conn.send({ t: 'ping' }); });
    } else if (NET.role === 'player') {
      if (NET.conn && now - NET.seen > DEAD_MS) playerLost('Keine Antwort vom Meister – verbinde neu …');
      else if (!NET.conn && now - NET.since > SEARCH_MS) playerLost(`Spiel ${NET.code} nicht gefunden – ist der Meister online? Suche weiter …`);
    }
  }, PING_MS);
}
function dropConn(p) {
  if (!NET.conns.includes(p)) return;
  NET.conns = NET.conns.filter(x => x !== p);
  p.conn.close();
  sfx('close');
  softRender();
}

/* ---- Spielleiter ---- */
async function hostGame(code, quiet = false) {
  NET.role = 'host';
  NET.code = code || NET.code || newCode();
  let lib;
  try { lib = await loadNet(); } catch (e) {
    rememberNet();
    netStatus('Offline – Spieler können erst beitreten, wenn du Internet hast.');
    return retryLater(() => NET.role === 'host' && hostGame(NET.code, true), 8000);
  }
  const keep = NET.code;
  netStop(true);
  NET.role = 'host';
  NET.code = keep;
  const r = openRoom(lib, NET.code);
  NET.room = r;
  rememberNet();
  NET.status = 'Bereit – Spieler können jetzt beitreten.';
  if (!quiet) sfx('join');
  // Jedem, der den Raum betritt, sagen: „Ich bin der Meister“
  r.room.onPeerJoin(pid => { if (NET.room === r) r.send({ t: 'host' }, pid).catch(() => {}); });
  r.room.onPeerLeave(pid => { const p = NET.conns.find(x => x.pid === pid); if (p) dropConn(p); });
  r.get((msg, pid) => {
    if (NET.room !== r || !msg || typeof msg !== 'object') return;
    let p = NET.conns.find(x => x.pid === pid);
    if (!p) {
      // Unbekannt (z. B. nach Neustart des Meisters)? Erst „hallo“ abwarten
      if (msg.t !== 'hello') { r.send({ t: 'host' }, pid).catch(() => {}); return; }
      p = { conn: link(r, pid), pid, name: 'Spieler', dev: '', heroId: null, joined: false, seen: Date.now() };
    }
    p.seen = Date.now();
    hostReceive(p, msg);
  });
  startBeat();
  render();
}

function statePayload() {
  const settings = {};
  SHARED_KEYS.forEach(k => { settings[k] = S.settings[k]; });
  return { players: S.players, enemies: S.enemies, round: S.round, turnId: S.turnId, fight: !!S.fight, settings };
}
function sendState(p) { try { if (p.conn.open) p.conn.send({ t: 'state', heroId: p.heroId, data: statePayload() }); } catch (e) { /* Verbindung weg */ } }
// Höchstens alle 50 ms senden – aber nie länger warten (sonst kommt z. B. „Alle heilen“ erst am Ende an)
let bcTimer = null, lastBc = 0;
function netBroadcastSoon() {
  if (bcTimer) return;
  const wait = Math.max(0, 50 - (performance.now() - lastBc));
  bcTimer = setTimeout(() => { bcTimer = null; lastBc = performance.now(); NET.conns.forEach(sendState); }, wait);
}

/* Live-Effekte: Ändert sich LP oder Mana durch jemand anderen, zeigen alle Bildschirme
   dieselben Herzen, Totenköpfe, Tropfen und Töne – als hätte man selbst getippt. */
function snapVals() { return new Map(all().map(c => [c.id, { hp: c.hp, mp: c.mp }])); }
function fxDiff(old) {
  all().forEach(c => {
    const o = old.get(c.id);
    if (!o) return;
    if (o.hp !== c.hp) fxChange(c, 'hp', o.hp, c.hp);
    if (c.maxMp > 0 && o.mp != null && o.mp !== c.mp) fxChange(c, 'mp', o.mp, c.mp);
  });
}
function fxChange(c, kind, before, after) {
  const host = document.querySelector(`#main [data-id="${c.id}"]`);
  const barEl = host && host.querySelector(kind === 'mp' ? '.bar.mana' : '.bar:not(.mana)');
  if (!barEl) return; // nicht auf dem Bildschirm → kein Effekt
  const r = barEl.getBoundingClientRect();
  const up = after > before;
  const x = r.left + r.width * (up ? 0.6 + Math.random() * 0.3 : 0.1 + Math.random() * 0.3), y = r.top + r.height / 2;
  const onScreen = r.bottom > 0 && r.top < innerHeight;
  if (kind === 'hp') {
    const full = up && after >= c.maxHp, ko = !up && before > 0 && after <= 0;
    if (onScreen) { if (ko) floatSkull(x, y); else floatHeart(x, y, up, full); }
    pop(up, c.maxHp > 0 ? after / c.maxHp : 0);
    if (full) setTimeout(() => sfx('full'), 60);
    if (ko) setTimeout(() => sfx('ko'), 90);
  } else {
    const full = up && after >= c.maxMp, empty = !up && before > 0 && after <= 0;
    if (onScreen) { if (empty) floatFlask(x, y); else floatMana(x, y, up, full); }
    manaPop(up, c.maxMp > 0 ? after / c.maxMp : 0);
    if (full) setTimeout(() => sfx('mfull'), 60);
    if (empty) setTimeout(() => sfx('mempty'), 60);
  }
}

function sanitizeHero(h) {
  h.name = String(h.name || 'Ohne Namen').slice(0, 40);
  h.cls = String(h.cls || '').slice(0, 40);
  h.notes = String(h.notes || '').slice(0, 5000);
  h.level = Math.max(1, num(h.level, 1));
  h.maxHp = Math.max(1, num(h.maxHp, 1));
  h.hp = clamp(num(h.hp, 0), 0, h.maxHp);
  h.temp = Math.max(0, num(h.temp, 0));
  h.ac = clamp(num(h.ac, 5), 0, 10);
  h.maxMp = Math.max(0, num(h.maxMp, 10));
  h.mp = clamp(num(h.mp, 0), 0, h.maxMp);
  h.ap = clamp(num(h.ap, 3), 0, 10);
  h.initBonus = num(h.initBonus, 0);
  h.attrs = (Array.isArray(h.attrs) ? h.attrs : []).slice(0, 6).map(v => num(v, 10));
  while (h.attrs.length < 6) h.attrs.push(10);
}

function hostReceive(p, msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.t === 'hello' && !p.joined) {
    if (NET.conns.filter(x => x.dev !== String(msg.dev || '')).length >= 4) { try { p.conn.send({ t: 'full' }); } catch (e) {} setTimeout(() => p.conn.close(), 500); return; }
    p.joined = true;
    p.name = String(msg.name || 'Spieler').slice(0, 24);
    p.dev = String(msg.dev || '').slice(0, 40) || 'x' + uid();
    // Dasselbe Gerät kommt wieder (z. B. nach Verbindungsabbruch)? Alte Verbindung weg, gleicher Charakter
    const old = NET.conns.find(x => x.dev === p.dev);
    if (old) { NET.conns = NET.conns.filter(x => x !== old); try { old.conn.close(); } catch (e) {} }
    const prev = S.assign[p.dev];
    NET.conns.push(p);
    if (prev && heroes().some(h => h.id === prev) && !NET.conns.some(x => x !== p && x.heroId === prev)) p.heroId = prev;
    sendState(p);
    sfx('join');
    buzz(60);
    if (!p.heroId) assignDialog(p); else softRender();
  } else if (msg.t === 'pong' || msg.t === 'ping') {
    if (msg.t === 'ping') try { p.conn.send({ t: 'pong' }); } catch (e) { /* egal */ }
  } else if (msg.t === 'hero' && p.heroId && msg.hero && typeof msg.hero === 'object') {
    const h = S.players.find(x => x.id === p.heroId);
    if (!h) return;
    // Spieler dürfen nur ihre eigenen Lebenspunkte und ihr Mana ändern – alles andere vergibt der Meister
    const m = msg.hero;
    const old = snapVals();
    if ('hp' in m) h.hp = m.hp;
    if ('mp' in m) h.mp = m.mp;
    if ('temp' in m) h.temp = Math.min(h.temp, num(m.temp, h.temp)); // nur verbrauchen, nie dazuerfinden
    sanitizeHero(h);
    save();
    softRender();
    fxDiff(old); // der Meister sieht und hört es auch
  }
}

function assignHero(p, heroId) {
  // Hatte schon jemand diesen Charakter? Dann wird er dort gelöst.
  NET.conns.forEach(x => { if (x !== p && heroId && x.heroId === heroId) { x.heroId = null; sendState(x); } });
  p.heroId = heroId || null;
  if (heroId) S.assign[p.dev] = heroId;
  sfx('next');
  save();
  sendState(p);
}

function assignDialog(p) {
  if (document.querySelector('.modal')) { softRender(); return; } // Zuweisen geht auch unter „Mein Held“
  const d = document.createElement('div');
  d.className = 'modal';
  d.innerHTML = `<div class="card dlg" role="dialog" aria-label="Charakter zuweisen">
    <h3>Neuer Spieler!</h3>
    <p class="hint"><b class="pname">${esc(p.name)}</b> ist beigetreten.<br>Welchen Charakter bekommt ${esc(p.name)}?</p>
    <div class="assign">${heroes().map(h => {
      const owner = NET.conns.find(x => x !== p && x.heroId === h.id);
      return `<button data-hero="${h.id}" class="${owner ? 'taken' : ''}">${esc(h.name)}${owner ? `<small>${esc(owner.name)}</small>` : ''}</button>`;
    }).join('')}</div>
    <button data-hero="" class="wide">Später</button>
  </div>`;
  document.body.appendChild(d);
  d.addEventListener('click', e => {
    const b = e.target.closest('[data-hero]');
    if (!b) return;
    if (b.dataset.hero) assignHero(p, b.dataset.hero); else sfx('close');
    d.remove();
    render();
  });
}

/* ---- Spieler ---- */
async function joinGame(code, name) {
  code = String(code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(code)) return netStatus('Bitte den 4-stelligen Code vom Meister eingeben.');
  let lib;
  try { lib = await loadNet(); } catch (e) {
    if (NET.role === 'player') return playerLost(e.message);
    return netStatus(e.message);
  }
  netStop(true);
  LOCAL = S;
  // Leerer Spielstand, bis der Meister seinen schickt; Anzeige-Einstellungen bleiben eigene
  S = { ...defaults(), players: [], enemies: [], settings: { ...LOCAL.settings }, tab: LOCAL.tab };
  NET.role = 'player';
  NET.code = code;
  NET.name = String(name || '').trim().slice(0, 24) || 'Spieler';
  NET.since = Date.now();
  rememberNet(); // auch nach Neuladen weiter versuchen
  NET.status = joinRetries ? `Suche Spiel ${code} … (Versuch ${joinRetries + 1})` : `Suche Spiel ${code} …`;
  const r = openRoom(lib, code);
  NET.room = r;
  const hello = pid => {
    const fresh = !NET.conn || NET.conn.pid !== pid;
    NET.conn = link(r, pid);
    NET.seen = Date.now();
    NET.conn.send({ t: 'hello', name: NET.name, dev: DEVICE + ':' + NET.name.toLowerCase() }); // Gerät + Name = Spieler
    if (fresh) { joinRetries = 0; netStatus('Verbunden – warte, bis dir der Meister einen Charakter gibt …'); sfx('join'); }
  };
  r.get((msg, pid) => {
    if (NET.room !== r || !msg || typeof msg !== 'object') return;
    if (msg.t === 'host') return hello(pid);                       // Meister meldet sich
    if (!NET.conn || NET.conn.pid !== pid) {
      if (msg.t !== 'state' && msg.t !== 'ping') return;           // nur der Meister schickt so etwas
      hello(pid);
    }
    NET.seen = Date.now();
    playerReceive(msg);
  });
  // Meister weg (App zu, neu geladen …)? Im Raum bleiben – er meldet sich von selbst, sobald er zurück ist
  r.room.onPeerLeave(pid => {
    if (NET.room !== r || !NET.conn || NET.conn.pid !== pid) return;
    NET.conn.close();
    NET.conn = null;
    NET.since = Date.now();
    sfx('end');
    netStatus('Meister kurz weg – warte, bis er wieder da ist …');
  });
  startBeat();
  render();
}

// Verbindung weg → Raum neu betreten, mit wachsender Pause, bis der Spieler „Verlassen“ drückt
function playerLost(msg) {
  if (NET.role !== 'player') return;
  if (NET.conn) NET.conn.close();
  NET.conn = null;
  NET.since = Date.now();
  if (joinRetries++ === 0) sfx('end');
  netStatus(msg);
  retryLater(() => { if (NET.role === 'player' && !NET.conn) joinGame(NET.code, NET.name); }, Math.min(1500 + joinRetries * 1000, 8000));
}

function playerReceive(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.t === 'ping') { try { NET.conn && NET.conn.send({ t: 'pong' }); } catch (e) { /* egal */ } return; }
  if (msg.t === 'pong') return;
  if (msg.t === 'full') { clearTimeout(retryTimer); clearInterval(beatTimer); NET.conn = null; try { NET.room.room.leave(); } catch (e) {} NET.room = null; netStatus('Das Spiel ist schon voll (4 Spieler).'); return; }
  if (msg.t !== 'state' || !msg.data) return;
  const d = msg.data;
  const mine = S.players.find(p => p.id === NET.myId);
  // Eigene, gerade getippte Änderungen nicht von einem älteren Stand überschreiben lassen
  const keepMine = mine && msg.heroId === NET.myId && performance.now() - NET.lastEdit < 1500;
  const old = snapVals();
  S.players = Array.isArray(d.players) ? d.players : [];
  if (keepMine) { const i = S.players.findIndex(p => p.id === mine.id); if (i >= 0) S.players[i] = mine; }
  S.enemies = Array.isArray(d.enemies) ? d.enemies : [];
  S.round = num(d.round, 1);
  S.turnId = d.turnId || null;
  // Kampf startet → alle Spieler springen auf „Kampf“; Kampf endet → zurück zu „Mein Held“
  const wasFight = !!S.fight;
  S.fight = !!d.fight;
  if (S.fight && !wasFight) {
    S.tab = 'kampf';
    window.scrollTo(0, 0);
    const m = document.querySelector('.modal'); if (m) m.remove();
    sfx('fight');
    buzz([80, 60, 80, 60, 200]);
  } else if (!S.fight && wasFight && S.tab === 'kampf') {
    S.tab = 'held';
    sfx('close');
  }
  if (d.settings) SHARED_KEYS.forEach(k => { if (k in d.settings) S.settings[k] = d.settings[k]; });
  const before = NET.myId;
  NET.myId = msg.heroId || null;
  if (NET.myId && NET.myId !== before) { NET.status = ''; if (!S.fight) S.tab = 'held'; window.scrollTo(0, 0); sfx('rest'); buzz(80); }
  NET.status = NET.myId ? '' : 'Verbunden – warte, bis dir der Meister einen Charakter gibt …';
  softRender();
  fxDiff(old);
}

let heroTimer = null;
function netSendHero() {
  NET.lastEdit = performance.now();
  clearTimeout(heroTimer);
  heroTimer = setTimeout(() => {
    const h = S.players.find(p => p.id === NET.myId);
    if (h && NET.conn && NET.conn.open) NET.conn.send({ t: 'hero', hero: h });
  }, 80);
}

/* ---- Reiter „Mein Held“ ---- */
function viewHeld() {
  if (NET.role === 'host') return viewLobby();
  if (NET.role === 'player') {
    const me = S.players.find(p => p.id === NET.myId);
    const box = `<div class="card net">
      <div class="netrow"><span>Spiel <b>${esc(NET.code)}</b> · ${esc(NET.name)}</span>
        <button data-act="leave" class="danger">Verlassen</button></div>
      ${NET.status ? `<p class="hint">${esc(NET.status)}</p>` : ''}
      ${!(NET.conn && NET.conn.open) ? '<button data-act="rejoin" class="wide">Neu verbinden</button>' : ''}
    </div>`;
    return me ? heroTile(me, true) + heroSheet(me, true) + box : box;
  }
  return viewStart();
}

/* ---- Startbildschirm: Hosten oder Beitreten ---- */
let startScreen = null; // null = Auswahl, 'join' = Code eingeben
const HOURGLASS = pixels([
  'KKKKKKKKK',
  '.KSSSSSK.',
  '.KS...SK.',
  '..KS.SK..',
  '...KSK...',
  '...KSK...',
  '..K.S.K..',
  '.K..S..K.',
  '.K.SSS.K.',
  'KKKKKKKKK'
], { K: '#a8916a', S: '#e8b93c' }, 'hourglass');

function viewStart() {
  const logo = `<div class="logo"><img src="icon-192.png" alt="" class="logoicon"><h1>Dannschn</h1><p>von Lennard Bosset</p></div>`;
  const status = NET.status ? `<p class="hint">${esc(NET.status)}</p>` : '';
  if (startScreen === 'join') {
    return `<div class="startscreen">${logo}
      <div class="card startcard">
        <label>Code vom Meister<input id="jCode" class="code" maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD"></label>
        <label>Dein Name<input id="jName" value="${esc(localStorage.getItem('dannschn-name') || '')}" autocomplete="off" maxlength="24" placeholder="z. B. Anna"></label>
        <button data-act="join" class="primary wide startbtn">Beitreten</button>
        <button data-act="back" class="wide">Zurück</button>
      </div>${status}</div>`;
  }
  return `<div class="startscreen">${logo}
    <div class="startbtns">
      <button data-act="host" class="primary startbtn">${NAV_ICONS.crown}Hosten</button>
      <button data-act="joinscreen" class="startbtn">${NAV_ICONS.helmet}Beitreten</button>
    </div>
    ${status}
    ${installCard()}
  </div>`;
}

/* ---- Warteraum: Spieler wartet auf seinen Charakter ---- */
function viewWait() {
  return `<div class="startscreen">
    <div class="logo"><h1>Dannschn</h1></div>
    <div class="card net startcard">
      <p class="hint">Spiel</p>
      <div class="bigcode">${esc(NET.code)}</div>
      ${HOURGLASS}
      <p class="waittxt">Warte auf den Meister …</p>
      <p class="hint">${NET.conn && NET.conn.open ? 'Er gibt dir gleich deinen Charakter mit allen Werten.' : esc(NET.status || 'Verbinde …')}</p>
      ${!(NET.conn && NET.conn.open) ? '<button data-act="rejoin" class="wide">Neu verbinden</button>' : ''}
      <button data-act="leave" class="danger wide">Verlassen</button>
    </div>
  </div>`;
}

function viewLobby() {
  const hs = heroes();
  return `${S.fight
      ? '<button data-tab="kampf" class="primary wide fightbtn">⚔ Zum laufenden Kampf</button>'
      : '<button data-act="fightstart" class="primary wide fightbtn">⚔ Kampf starten!</button>'}
  <div class="card net">
    <p class="hint">Code für deine Spieler</p>
    <div class="bigcode">${esc(NET.code)}</div>
    <p class="hint">${esc(NET.status)}</p>
    ${!NET.room ? '<button data-act="rehost" class="wide">Neu verbinden</button>' : ''}
  </div>
  <h2>Spieler ${NET.conns.length}/4</h2>
  ${NET.conns.length ? NET.conns.map((p, i) => `<div class="card">
      <div class="netrow"><b class="pname">${esc(p.name)}</b>
        <span class="hint">${p.heroId ? 'spielt ' + esc((hs.find(h => h.id === p.heroId) || {}).name || '?') : 'noch kein Charakter'}</span></div>
      <div class="assign">${hs.map(h => `<button data-act="assign" data-p="${i}" data-hero="${h.id}" class="${p.heroId === h.id ? 'primary' : ''}">${esc(h.name)}</button>`).join('')}</div>
    </div>`).join('') : '<p class="empty">Noch niemand beigetreten.</p>'}
  <div class="row gap"><button data-act="heal" class="primary healbtn">♥ Alle heilen</button><button data-act="refill" class="healbtn manabtn">✦ Alle auffüllen</button></div>
  <h2>Regler</h2>
  ${viewRegler()}
  <button data-act="unhost" class="danger wide">Hosting beenden</button>
  <p class="hint">Lass die App beim Spielen offen – du bist der Treffpunkt für alle.</p>`;
}

/* Neu zeichnen, aber nicht, während jemand gerade tippt */
let pendingRender = false;
const isTyping = () => {
  const a = document.activeElement;
  return !!a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['range', 'checkbox', 'file'].includes(a.type)));
};
function softRender() { if (isTyping()) pendingRender = true; else render(); }
document.addEventListener('focusout', () => {
  if (pendingRender) setTimeout(() => { if (!isTyping() && pendingRender) { pendingRender = false; render(); } }, 0);
});

/* =====================================================================
   App-Gefühl: Vollbild, Zurück-Taste abfangen, alles merken
   ===================================================================== */
const standalone = () => matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches || navigator.standalone;

function goFullscreen() {
  if (!S.settings.fullscreen || standalone() || document.fullscreenElement || !document.fullscreenEnabled) return;
  document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}

// Zurück-Taste: statt die App zu schließen, erst Fenster zu, sonst zum Kampf-Reiter
let backArmed = false;
function armBack() {
  if (backArmed) return;
  history.pushState({ dannschn: 1 }, '');
  backArmed = true;
}
window.addEventListener('popstate', () => {
  backArmed = false;
  const modal = document.querySelector('.modal');
  if (modal) { modal.remove(); sfx('close'); render(); }
  else if (!NET.role && startScreen) { startScreen = null; sfx('close'); render(); }
  else if (!NET.role || (NET.role === 'player' && !NET.myId)) sfx('click');
  else if (selSheet && S.tab === 'helden') { selSheet = null; S.sel = null; sfx('close'); save(); render(); }
  else if (S.tab !== 'kampf') { S.tab = 'kampf'; sfx('tab'); save(); render(); window.scrollTo(0, 0); }
  else sfx('click');
  armBack();
});

// Bei jeder Berührung: Vollbild und Zurück-Schutz (Browser erlauben beides nur nach einer Berührung)
document.addEventListener('pointerdown', () => { armBack(); goFullscreen(); }, true);

// Halb ausgefülltes Gegner-Formular merken
const DRAFT_IDS = ['eName', 'eHp', 'eAc', 'eIni', 'eN'];
function updateDraft(el) {
  if (!DRAFT_IDS.includes(el.id) || NET.role === 'player') return;
  S.draft = { ...S.draft, [el.id]: el.value };
  localStorage.setItem(KEY, JSON.stringify(S));
}
document.addEventListener('input', e => updateDraft(e.target));

// Scroll-Position je Reiter merken
const SCROLL_KEY = 'dannschn-scroll';
let scrollSave = null;
window.addEventListener('scroll', () => {
  clearTimeout(scrollSave);
  scrollSave = setTimeout(() => {
    const all = JSON.parse(sessionStorage.getItem(SCROLL_KEY) || '{}');
    all[S.tab] = Math.round(window.scrollY);
    sessionStorage.setItem(SCROLL_KEY, JSON.stringify(all));
  }, 150);
}, { passive: true });

// Geht die App in den Hintergrund: sofort sichern. Kommt sie zurück: Verbindung prüfen.
let hiddenAt = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); save(); return; }
  // Lange im Hintergrund? Dann den Raum frisch betreten – Spieler melden sich automatisch neu an
  if (NET.role === 'host' && (!NET.room || Date.now() - hiddenAt > DEAD_MS)) hostGame(NET.code, true);
  if (NET.role === 'player' && (!(NET.conn && NET.conn.open) || Date.now() - NET.seen > DEAD_MS)) { joinRetries = 0; joinGame(NET.code, NET.name); }
});
window.addEventListener('pagehide', () => save());
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.target.id === 'jCode' || e.target.id === 'jName')) { e.preventDefault(); document.querySelector('[data-act=join]')?.click(); }
});

// Mehrere Tabs im selben Browser (z. B. zum Testen) dürfen sich nicht gegenseitig die Rolle klauen:
// Jeder Tab merkt sich seine Rolle selbst. Ein neuer Tab übernimmt die gespeicherte Rolle nur,
// wenn kein anderer Tab der App gerade offen ist (z. B. App wurde geschlossen und neu geöffnet).
const tabs = 'BroadcastChannel' in window ? new BroadcastChannel('dannschn-tabs') : null;
if (tabs) tabs.onmessage = e => { if (e.data === 'wer-ist-da?') tabs.postMessage('ich'); };
function otherTabOpen() {
  if (!tabs) return Promise.resolve(false);
  return new Promise(res => {
    const t = setTimeout(() => { tabs.removeEventListener('message', h); res(false); }, 250);
    const h = e => { if (e.data === 'ich') { clearTimeout(t); tabs.removeEventListener('message', h); res(true); } };
    tabs.addEventListener('message', h);
    tabs.postMessage('wer-ist-da?');
  });
}
const readNet = store => { try { const s = JSON.parse(store.getItem(NET_KEY) || 'null'); return s && s.code && (s.role === 'host' || s.role === 'player') ? s : null; } catch (e) { return null; } };
const tabNet = readNet(sessionStorage);
if (tabNet) Object.assign(NET, { role: tabNet.role, code: tabNet.code, name: tabNet.name || '', status: 'Verbinde …' });
render();
if (!document.body.classList.contains('start')) try { window.scrollTo(0, JSON.parse(sessionStorage.getItem(SCROLL_KEY) || '{}')[S.tab] || 0); } catch (e) { /* egal */ }

// War vorher ein Mehrspieler-Spiel aktiv? Dann automatisch wieder verbinden.
function resumeNet(saved) {
  if (saved.role === 'host') hostGame(saved.code, true);
  else joinGame(saved.code, saved.name);
}
if (tabNet) resumeNet(tabNet);
else {
  const appNet = readNet(localStorage);
  if (appNet) otherTabOpen().then(busy => { if (!busy && !NET.role) resumeNet(appNet); });
}

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
