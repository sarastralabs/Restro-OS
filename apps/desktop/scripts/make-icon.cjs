// Generates the default Restro OS app icon (icon.png, 256x256): an orange rounded square with a white "R".
// No image libraries needed; run: node scripts/make-icon.cjs
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const S = 256;
const px = Buffer.alloc(S * S * 4);
const ORANGE = [234, 88, 12];
const R_GLYPH = [
  "11110",
  "10001",
  "10001",
  "11110",
  "10100",
  "10010",
  "10001",
];

function inRounded(x, y, r) {
  const cx = x < r ? r : x > S - 1 - r ? S - 1 - r : x;
  const cy = y < r ? r : y > S - 1 - r ? S - 1 - r : y;
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

const cell = 22;
const gx = Math.round((S - 5 * cell) / 2);
const gy = Math.round((S - 7 * cell) / 2);

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4;
    if (!inRounded(x, y, 56)) continue;
    const col = Math.floor((x - gx) / cell);
    const row = Math.floor((y - gy) / cell);
    const white = row >= 0 && row < 7 && col >= 0 && col < 5 && R_GLYPH[row][col] === "1";
    const [r, g, b] = white ? [255, 255, 255] : ORANGE;
    px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255;
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);
fs.writeFileSync(path.join(__dirname, "..", "icon.png"), png);
console.log("wrote icon.png", png.length, "bytes");
