'use strict';
/* Dannschn – Spielleiter-App
   Alles wird automatisch im Browser-Speicher (localStorage) des Geräts gesichert. */

const KEY = 'dannschn-v1';
const $ = s => document.querySelector(s);
const uid = () => Math.random().toString(36).slice(2, 9);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mod = v => { const m = Math.floor((v - 10) / 2); return (m >= 0 ? '+' : '') + m; };
const d20 = () => 1 + Math.floor(Math.random() * 20);

const DEF_ATTRS = ['STÄ', 'GES', 'KON', 'INT', 'WEI', 'CHA'];

const newPlayer = i => ({
  id: uid(), name: 'Spieler ' + (i + 1), cls: '', level: 1,
  hp: 20, maxHp: 20, temp: 0, ac: 5, initBonus: 0, init: null,
  attrs: DEF_ATTRS.map(() => 10), notes: ''
});

const defaults = () => ({
  settings: {
    playerCount: 4, fontScale: 100, lowHp: 25,
    light: false, enemyNumbers: true, skipDown: true, vibrate: true, sound: true,
    attrNames: [...DEF_ATTRS]
  },
  players: [0, 1, 2, 3].map(newPlayer),
  enemies: [],
  templates: {},
  round: 1,
  turnId: null,
  tab: 'kampf'
});

function normalize(d) {
  const def = defaults();
  const s = { ...def, ...d, settings: { ...def.settings, ...(d.settings || {}) } };
  s.players = (Array.isArray(d.players) ? d.players : []).slice(0, 4).map((p, i) => ({ ...newPlayer(i), ...p }));
  while (s.players.length < 4) s.players.push(newPlayer(s.players.length));
  s.enemies = Array.isArray(d.enemies) ? d.enemies : [];
  s.templates = d.templates && typeof d.templates === 'object' ? d.templates : {};
  // Rüstung liegt immer zwischen 0 und 10
  [...s.players, ...s.enemies, ...Object.values(s.templates)].forEach(x => { x.ac = clamp(num(x.ac, 5), 0, 10); });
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
const save = () => localStorage.setItem(KEY, JSON.stringify(S));
let selSheet = null; // welcher Charakterbogen gerade offen ist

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
function bar(c) {
  const pct = c.maxHp > 0 ? clamp(c.hp / c.maxHp * 100, 0, 100) : 0;
  const tp = c.maxHp > 0 ? clamp((c.temp || 0) / c.maxHp * 100, 0, 100) : 0;
  const cls = c.hp <= 0 ? 'down' : pct <= S.settings.lowHp ? 'bad' : pct <= 50 ? 'warn' : 'good';
  const hidden = isEnemy(c) && !S.settings.enemyNumbers;
  // Nur die aktuellen Lebenspunkte als Zahl
  const label = hidden ? (c.hp <= 0 ? 'besiegt' : '') : String(c.hp);
  return `<div class="bar tap ${cls}" role="meter" aria-valuemin="0" aria-valuemax="${c.maxHp}" aria-valuenow="${c.hp}"
      title="Links tippen: −1 LP · Rechts tippen: +1 LP">
    <div class="fill" style="width:${pct}%"></div>${tp ? `<div class="temp" style="width:${tp}%"></div>` : ''}
    <span>${pxHeart(false)}${label}</span></div>`;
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
document.querySelectorAll('[data-ico]').forEach(el => { el.outerHTML = NAV_ICONS[el.dataset.ico]; });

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
  close: [[659, 0, .04], [523, .05, .04], [392, .1, .06]]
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
  d.addEventListener('click', e => {
    const b = e.target.closest('[data-dlg]');
    if (!b && e.target !== d) return;
    const k = b ? b.dataset.dlg : 'x';
    const v = Math.max(0, num(d.querySelector('#dlgVal').value, 0));
    if (k === '-') { changeHp(c, -v); pop(false); buzz(30); }
    else if (k === '+') { changeHp(c, v); pop(true); buzz(30); }
    else if (k === '=') { c.hp = clamp(v, 0, c.maxHp); sfx('click'); }
    else sfx('close');
    d.remove();
    save();
    render();
  });
}

const ACT_SOUND = {
  hpedit: 'open',
  next: 'next', prev: 'prev', roll: 'roll', addEnemy: 'add', delEnemy: 'del', deltpl: 'del',
  end: 'end', rest: 'rest', reset: 'del'
};

function floatHeart(x, y, heal) {
  const now = performance.now();
  streak = now - lastTap < 700 ? Math.min(streak + 1, 12) : 0;
  lastTap = now;
  const el = document.createElement('div');
  el.className = 'floatheart';
  el.innerHTML = pxHeart(!heal);
  // Jedes Herz etwas anders: Größe, Neigung, Drift – bei schnellem Tippen leicht wachsend
  const scale = 0.75 + Math.random() * 0.5 + streak * 0.04;
  const rot = Math.random() * 44 - 22;
  const dx = Math.random() * 50 - 25;
  el.style.cssText = `left:${x}px;top:${y}px;--s:${scale.toFixed(2)};--r:${rot.toFixed(0)}deg;--dx:${dx.toFixed(0)}px`;
  document.body.appendChild(el);
  el.addEventListener('animationend', () => el.remove());
}

/* ---------- Zahlenfelder: links −1, rechts +1, Mitte = tippen ---------- */
const isNumInput = el => el && el.tagName === 'INPUT' && el.type === 'number';

function zoneOf(input, x) {
  const r = input.getBoundingClientRect();
  const w = Math.min(r.width * 0.35, 70);
  return x < r.left + w ? -1 : x > r.right - w ? 1 : 0;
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
  // Felder aus Charakterbogen/Kampf übernehmen und speichern
  if (input.dataset.f || input.dataset.s) input.dispatchEvent(new Event('change', { bubbles: true }));
}

document.addEventListener('pointerdown', e => {
  const t = e.target;
  if (!isNumInput(t)) return;
  const dir = zoneOf(t, e.clientX);
  if (!dir) return; // Mitte: normal zum Eintippen
  e.preventDefault(); // Tastatur nicht öffnen
  stepInput(t, dir, e.clientX, e.clientY);
});
// Auf Touch-Geräten zusätzlich Fokus/Tastatur am Rand verhindern
document.addEventListener('touchstart', e => {
  const t = e.target;
  if (isNumInput(t) && zoneOf(t, e.touches[0].clientX)) e.preventDefault();
}, { passive: false });
document.addEventListener('mousedown', e => {
  if (isNumInput(e.target) && zoneOf(e.target, e.clientX)) e.preventDefault();
});

function tapBar(barEl, e) {
  const host = barEl.closest('[data-id]');
  const c = host && find(host.dataset.id);
  if (!c) return;
  const r = barEl.getBoundingClientRect();
  const x = e.clientX || r.left + r.width / 2, y = e.clientY || r.top + r.height / 2;
  const heal = x > r.left + r.width / 2;
  changeHp(c, heal ? 1 : -1);
  save();
  barEl.outerHTML = bar(c); // nur den Balken neu zeichnen – schnell und ohne Flackern
  host.classList.toggle('isdown', c.hp <= 0);
  floatHeart(x, y, heal);
  pop(heal, c.maxHp > 0 ? c.hp / c.maxHp : 0);
  buzz(8);
}

/* ---------- Ansichten ---------- */
function combCard(c, current) {
  const e = isEnemy(c);
  return `<div class="card comb ${e ? 'enemy' : 'hero'} ${current ? 'current' : ''} ${c.hp <= 0 ? 'isdown' : ''}" data-id="${c.id}">
    <div class="head">
      <input class="init" type="number" inputmode="numeric" data-f="init" value="${c.init ?? ''}" placeholder="Ini" aria-label="Initiative">
      <div class="title"><b>${esc(c.name)}</b><small>${e ? 'Gegner' : esc(c.cls || 'Held')} · Ini ${c.initBonus >= 0 ? '+' : ''}${c.initBonus}</small></div>
      ${shield(c.ac)}
      <button class="icon" data-act="hpedit" aria-label="LP-Wert eingeben">±</button>
      ${e ? '<button class="icon" data-act="delEnemy" aria-label="Gegner entfernen">✕</button>' : ''}
    </div>
    ${bar(c)}
  </div>`;
}

function viewKampf() {
  const list = order();
  const tpl = Object.entries(S.templates);
  return `
  <section class="toolbar">
    <div class="round">Runde <b>${S.round}</b></div>
    <button data-act="prev" aria-label="Vorheriger Zug">◀</button>
    <button data-act="next" class="primary">Nächster Zug ▶</button>
  </section>
  <div class="row gap">
    <button data-act="roll">Initiative würfeln</button>
    <button data-act="end" class="danger">Kampf beenden</button>
  </div>
  <div class="list">${list.map(c => combCard(c, c.id === S.turnId)).join('') || '<p class="empty">Keine Teilnehmer.</p>'}</div>

  <h2>Gegner hinzufügen</h2>
  <div class="card">
    <label>Name<input id="eName" placeholder="z. B. Goblin" autocomplete="off"></label>
    <div class="grid4">
      <label>LP<input id="eHp" type="number" inputmode="numeric" value="10" min="1"></label>
      <label>Rüstung<input id="eAc" type="number" inputmode="numeric" value="5" min="0" max="10"></label>
      <label>Init-Bonus<input id="eIni" type="number" inputmode="numeric" value="0"></label>
      <label>Anzahl<input id="eN" type="number" inputmode="numeric" value="1" min="1" max="20"></label>
    </div>
    <button data-act="addEnemy" class="primary wide">+ Hinzufügen</button>
    ${tpl.length ? `<div class="chips">${tpl.map(([n, t]) => `<span class="chip">
        <button data-act="tpl" data-n="${esc(n)}">${esc(n)} <small>${t.hp} LP · RK ${t.ac}</small></button>
        <button data-act="deltpl" data-n="${esc(n)}" aria-label="Vorlage ${esc(n)} löschen">✕</button></span>`).join('')}</div>
      <p class="hint">Gespeicherte Gegner antippen, um sie ins Formular zu übernehmen.</p>` : ''}
  </div>`;
}

function heroTile(p) {
  return `<div class="card hero tile ${p.id === selSheet ? 'sel' : ''} ${p.hp <= 0 ? 'isdown' : ''}" data-id="${p.id}">
    <div class="head">
      <div class="title"><b>${esc(p.name)}</b><small>${esc(p.cls || 'Klasse ?')} · St. ${p.level}</small></div>
      ${shield(p.ac)}
    </div>
    ${bar(p)}
    <div class="actions">
      <button data-act="hpedit" aria-label="LP-Wert eingeben">± Wert</button>
      <button data-act="sheet">Bogen</button>
    </div>
  </div>`;
}

function heroSheet(p) {
  const names = S.settings.attrNames;
  return `<div class="card hero sheet" data-id="${p.id}">
    <div class="head"><h3>Charakterbogen</h3><button class="icon" data-act="sheet" aria-label="Bogen schließen">✕</button></div>
    <div class="grid2">
      ${fld('Name', 'name', p.name, 'text')}${fld('Klasse / Volk', 'cls', p.cls, 'text')}
      ${fld('Stufe', 'level', p.level, 'number', 'min="1"')}${fld('Rüstung (0–10)', 'ac', p.ac, 'number', 'min="0" max="10"')}
      ${fld('LP aktuell', 'hp', p.hp, 'number', `min="0" max="${p.maxHp}"`)}${fld('LP maximal', 'maxHp', p.maxHp, 'number', 'min="1"')}
      ${fld('Temporäre LP', 'temp', p.temp, 'number', 'min="0"')}${fld('Initiative-Bonus', 'initBonus', p.initBonus)}
    </div>
    <div class="attrs">${names.map((a, i) => `<label class="attr"><span>${esc(a)}</span>
      <input type="number" inputmode="numeric" data-f="attr" data-i="${i}" value="${p.attrs[i] ?? 10}" aria-label="${esc(a)}">
      <em>${mod(p.attrs[i] ?? 10)}</em></label>`).join('')}</div>
    <label>Notizen, Ausrüstung, Zauber …<textarea data-f="notes" rows="6">${esc(p.notes)}</textarea></label>
  </div>`;
}

function viewHelden() {
  const hs = heroes();
  const open = hs.find(p => p.id === selSheet);
  return `<div class="row gap"><button data-act="rest">Lange Rast – alle heilen</button></div>
    <div class="heroes">${hs.map(heroTile).join('')}</div>
    ${open ? heroSheet(open) : '<p class="hint">Balken links antippen: −1 LP · rechts antippen: +1 LP</p>'}`;
}

function viewRegler() {
  const s = S.settings;
  const rng = (l, k, min, max, unit = '') => `<label class="range">${l} <b id="v_${k}">${s[k]}${unit}</b>
    <input type="range" min="${min}" max="${max}" data-s="${k}" data-unit="${unit}" value="${s[k]}"></label>`;
  const tog = (l, k) => `<label class="toggle"><span>${l}</span><input type="checkbox" data-s="${k}" ${s[k] ? 'checked' : ''}></label>`;
  return `
  <div class="card">
    ${rng('Anzahl Spieler', 'playerCount', 1, 4)}
    ${rng('Schriftgröße', 'fontScale', 80, 140, '%')}
    ${rng('Rot ab wenig LP', 'lowHp', 10, 50, '%')}
  </div>
  <div class="card">
    ${tog('Helles Design', 'light')}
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
  const view = { kampf: viewKampf, helden: viewHelden, einst: viewRegler }[S.tab] || viewKampf;
  $('#main').innerHTML = view();
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
  const cur = find(S.turnId);
  $('#sub').textContent = cur ? `Runde ${S.round} · am Zug: ${cur.name}` : `${heroes().length} Helden · ${S.enemies.length} Gegner`;
  if (sel) { const el = document.querySelector(sel); if (el) el.focus(); }
}

/* ---------- Aktionen ---------- */
const actions = {
  sheet(c) {
    selSheet = selSheet === c.id ? null : c.id;
    if (selSheet) setTimeout(() => document.querySelector('.sheet')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  },
  hpedit(c) { hpDialog(c); return 'keep'; },
  roll() {
    if (S.turnId && !confirm('Initiative für alle neu würfeln und bei Runde 1 beginnen?')) return;
    all().forEach(c => { c.init = d20() + num(c.initBonus); });
    S.round = 1;
    S.turnId = null;
    advance(1);
    buzz(40);
  },
  next() { advance(1); buzz(15); },
  prev() { advance(-1); },
  end() {
    if (!confirm('Kampf beenden? Alle Gegner werden entfernt, die LP der Helden bleiben.')) return;
    S.enemies = [];
    S.players.forEach(p => { p.init = null; });
    S.round = 1;
    S.turnId = null;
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
    buzz(20);
  },
  tpl(_, b) {
    const t = S.templates[b.dataset.n];
    if (!t) return;
    $('#eName').value = b.dataset.n;
    $('#eHp').value = t.hp;
    $('#eAc').value = t.ac;
    $('#eIni').value = t.initBonus;
    $('#eN').focus();
    return 'keep';
  },
  deltpl(_, b) { delete S.templates[b.dataset.n]; },
  delEnemy(c) {
    if (S.turnId === c.id) advance(1);
    S.enemies = S.enemies.filter(e => e !== c);
    if (S.turnId === c.id) S.turnId = null;
  },
  rest() {
    if (!confirm('Alle Helden auf volle LP setzen?')) return;
    heroes().forEach(p => { p.hp = p.maxHp; p.temp = 0; });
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
  if (barEl) return tapBar(barEl, e);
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
const NUM_FIELDS = ['level', 'hp', 'maxHp', 'temp', 'ac', 'initBonus'];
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
      S.tab = 'einst';
      save(); render();
      alert('Daten geladen.');
    } catch (err) {
      alert('Die Datei konnte nicht gelesen werden: ' + err.message);
    }
  };
  r.readAsText(file);
}

render();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
