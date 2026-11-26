// Generates generic app icons (coin with a small bar graph) as PNGs; no external assets.
// Usage: node scripts/make-icons.mjs   (writes into public/)
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BG = [0x1f, 0x4e, 0x79];
const COIN = [0xf2, 0xc1, 0x4e];
const RING = [0xd9, 0x9a, 0x1c];
const BAR = [0x1f, 0x4e, 0x79];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function pixel(x, y, size) {
  const u = x / size - 0.5;
  const v = y / size - 0.5;
  const r = Math.hypot(u, v);
  if (r > 0.34) return BG;
  if (r > 0.3) return RING;
  // bars inside the coin
  const bars = [
    [-0.15, 0.1],
    [-0.04, 0.0],
    [0.07, -0.1],
  ];
  for (const [bx, top] of bars) {
    if (u >= bx && u < bx + 0.08 && v >= top && v <= 0.14) return BAR;
  }
  return COIN;
}

function png(size) {
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) {
      // 2x2 supersampling for smooth edges
      const acc = [0, 0, 0];
      for (const dx of [0.25, 0.75]) for (const dy of [0.25, 0.75]) {
        const p = pixel(x + dx, y + dy, size);
        acc[0] += p[0]; acc[1] += p[1]; acc[2] += p[2];
      }
      row[1 + x * 3] = acc[0] >> 2;
      row[2 + x * 3] = acc[1] >> 2;
      row[3 + x * 3] = acc[2] >> 2;
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = fileURLToPath(new URL('../public/', import.meta.url));
mkdirSync(out, { recursive: true });
for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
  writeFileSync(out + name, png(size));
  console.log(`wrote public/${name}`);
}
