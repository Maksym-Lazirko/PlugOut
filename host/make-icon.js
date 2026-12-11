// Build PlugOut.ico — the 48x48 shortcut icon.
// The icon matches the app mark: a chip outline with a plus inside.

'use strict';

const fs = require('fs');
const path = require('path');

const SIZE = 48;
const pixels = Buffer.alloc(SIZE * SIZE * 4);

function put(x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
  const i = (y * SIZE + x) * 4;
  pixels[i] = b;
  pixels[i + 1] = g;
  pixels[i + 2] = r;
  pixels[i + 3] = a == null ? 255 : a;
}

function rect(x, y, w, h, r, g, b) {
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) put(xx, yy, r, g, b);
  }
}

function box(x, y, w, h, stroke, r, g, b) {
  rect(x, y, w, stroke, r, g, b);
  rect(x, y + h - stroke, w, stroke, r, g, b);
  rect(x, y, stroke, h, r, g, b);
  rect(x + w - stroke, y, stroke, h, r, g, b);
}

// Platinum tile.
rect(0, 0, SIZE, SIZE, 220, 220, 220);
box(0, 0, SIZE, SIZE, 1, 0, 0, 0);

// Chip outline and plus.
box(9, 9, 30, 30, 2, 0, 0, 0);
box(19, 19, 10, 10, 2, 0, 0, 0);
rect(23, 19, 2, 10, 0, 0, 0);
rect(19, 23, 10, 2, 0, 0, 0);

// 32-bit ICO: header, directory, BITMAPINFOHEADER, XOR pixels, AND mask.
const xor = Buffer.alloc(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const src = ((SIZE - 1 - y) * SIZE + x) * 4;
    const dst = (y * SIZE + x) * 4;
    pixels.copy(xor, dst, src, src + 4);
  }
}
const maskRow = Math.ceil(SIZE / 32) * 4;
const and = Buffer.alloc(maskRow * SIZE, 0);
const imageSize = xor.length + and.length;

const header = Buffer.alloc(6 + 16 + 40);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(1, 4);
header.writeUInt8(SIZE, 6);
header.writeUInt8(SIZE, 7);
header.writeUInt8(0, 8);
header.writeUInt8(0, 9);
header.writeUInt16LE(1, 10);
header.writeUInt16LE(32, 12);
header.writeUInt32LE(imageSize, 14);
header.writeUInt32LE(22, 18);
header.writeUInt32LE(40, 22);
header.writeInt32LE(SIZE, 26);
header.writeInt32LE(SIZE * 2, 30);
header.writeUInt16LE(1, 34);
header.writeUInt16LE(32, 36);
header.writeUInt32LE(0, 38);
header.writeUInt32LE(imageSize, 42);
header.writeInt32LE(0, 46);
header.writeInt32LE(0, 50);
header.writeUInt32LE(0, 54);
header.writeUInt32LE(0, 58);

const out = path.join(__dirname, '..', 'PlugOut.ico');
fs.writeFileSync(out, Buffer.concat([header, xor, and]));
console.log('Wrote ' + out);
