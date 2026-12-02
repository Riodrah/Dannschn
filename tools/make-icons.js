// Erzeugt das Pixel-App-Icon in allen Größen (PNG + SVG) – ohne Zusatzpakete.
// Aufruf im Projektordner:  node tools/make-icons.js
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const N = 32; // Pixel-Raster 32×32
const C = {
  bg: [21, 17, 13], bg2: [29, 24, 19], frame: [232, 185, 60], bronze: [122, 92, 50], out: [10, 8, 6],
  blue: [47, 95, 192], blueHi: [143, 180, 255], blueLo: [28, 60, 134],
  red: [224, 48, 42], redLo: [122, 16, 16], redHi: [255, 214, 208],
  steel: [201, 206, 216], steelHi: [255, 255, 255], gold: [232, 185, 60], grip: [122, 74, 30]
};
const px = Array.from({ length: N }, (_, y) => Array.from({ length: N }, (_, x) => ((x + y) % 2 ? C.bg2 : C.bg)));
const set = (x, y, c) => { if (x >= 0 && y >= 0 && x < N && y < N) px[y][x] = c; };

// Goldrahmen mit Bronze-Innenkante
for (let i = 0; i < N; i++) {
  for (const [x, y] of [[i, 0], [i, N - 1], [0, i], [N - 1, i]]) set(x, y, C.out);
  for (const [x, y] of [[i, 1], [i, N - 2], [1, i], [N - 2, i]]) if (i > 0 && i < N - 1) set(x, y, C.frame);
  for (const [x, y] of [[i, 2], [i, N - 3], [2, i], [N - 3, i]]) if (i > 1 && i < N - 2) set(x, y, C.bronze);
}

// Zwei gekreuzte Schwerter (Klinge oben, Griff unten)
function sword(dir) {
  // dir = +1: von links oben nach rechts unten (Griff rechts unten); -1: gespiegelt
  const P = t => (dir > 0 ? [5 + t, 5 + t] : [26 - t, 5 + t]);
  for (let t = 0; t <= 17; t++) {           // Klinge
    const [x, y] = P(t);
    set(x, y, C.steelHi); set(x + dir, y, C.steel); set(x, y + 1, C.out);
  }
  const [gx, gy] = P(18);                    // Parierstange
  for (let k = -2; k <= 2; k++) set(gx + k * dir, gy - k, C.gold);
  for (let t = 19; t <= 21; t++) { const [x, y] = P(t); set(x, y, C.grip); } // Griff
  const [kx, ky] = P(22); set(kx, ky, C.gold); set(kx + dir, ky, C.gold);       // Knauf
}
sword(1);
sword(-1);

// Blaues Schild in der Mitte
const rows = { 7: [8, 23], 8: [8, 23], 9: [8, 23], 10: [8, 23], 11: [8, 23], 12: [8, 23], 13: [8, 23], 14: [8, 23], 15: [8, 23],
  16: [8, 23], 17: [8, 23], 18: [9, 22], 19: [9, 22], 20: [10, 21], 21: [11, 20], 22: [12, 19], 23: [13, 18], 24: [14, 17], 25: [15, 16] };
for (const [y, [a, b]] of Object.entries(rows)) {
  for (let x = a; x <= b; x++) {
    const edge = x === a || x === b || +y === 7 || !rows[+y + 1] || x < rows[+y + 1][0] || x > rows[+y + 1][1];
    set(x, +y, edge ? C.out : x === a + 1 ? C.blueHi : x === b - 1 ? C.blueLo : +y === 8 ? C.blueHi : C.blue);
  }
}

// Rotes Herz auf dem Schild
const HEART = [
  '.RRR.RRR.',
  'RRWRRRRRR',
  'RWRRRRRRR',
  'RRRRRRRRR',
  '.RRRRRRR.',
  '..RRRRR..',
  '...RRR...',
  '....R....'
];
const hx = 11, hy = 10;
HEART.forEach((row, y) => [...row].forEach((ch, x) => {
  if (ch === 'R') set(hx + x, hy + y, C.red);
  if (ch === 'W') set(hx + x, hy + y, C.redHi);
}));
// dunkler Rand ums Herz
HEART.forEach((row, y) => [...row].forEach((ch, x) => {
  if (ch !== '.') return;
  const n = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => (HEART[y + dy] || '')[x + dx] && HEART[y + dy][x + dx] !== '.');
  if (n) set(hx + x, hy + y, C.redLo);
}));

/* ---- PNG schreiben ---- */
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
function png(size, scale, offset) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const sx = Math.floor((x - offset) / scale), sy = Math.floor((y - offset) / scale);
      const c = sx >= 0 && sy >= 0 && sx < N && sy < N ? px[sy][sx] : ((Math.floor(x / scale) + Math.floor(y / scale)) % 2 ? C.bg2 : C.bg);
      raw.set(c, y * (size * 3 + 1) + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8 Bit, RGB
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const out = path.join(__dirname, '..');
const write = (name, size, scale, offset = 0) => { fs.writeFileSync(path.join(out, name), png(size, scale, offset)); console.log(name, size + 'px'); };
write('icon-192.png', 192, 6);
write('icon-512.png', 512, 16);
write('icon-maskable-512.png', 512, 12, 64);   // mit Rand: bleibt in runden Icons komplett sichtbar
write('apple-touch-icon.png', 180, 5, 10);
write('favicon-32.png', 32, 1);

// SVG (scharf in jeder Größe)
let rects = '';
for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) rects += `<rect x="${x}" y="${y}" width="1" height="1" fill="rgb(${px[y][x].join(',')})"/>`;
fs.writeFileSync(path.join(out, 'icon.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${N} ${N}" shape-rendering="crispEdges">${rects}</svg>\n`);
console.log('icon.svg');
