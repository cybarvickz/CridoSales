#!/usr/bin/env node
/*
 * Generates the CridoSales PWA icons without external dependencies.
 * Run with: node scripts/generate-icons.js
 */
"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "icons");

const BACKGROUND = [10, 61, 46];
const CREAM = [246, 239, 225];
const AMBER = [245, 158, 11];

const BARS = [
  { center: 0.40, top: 0.50, bottom: 0.72, width: 0.12 },
  { center: 0.50, top: 0.40, bottom: 0.72, width: 0.12 },
  { center: 0.60, top: 0.30, bottom: 0.72, width: 0.12 }
];

const ACCENT = { x: 0.74, y: 0.28, radius: 0.085 };

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    crc ^= buffer[index];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBuffer, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePNG(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

function pointToSegmentDistance(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lengthSquared = dx * dx + dy * dy;

  if (lengthSquared === 0) {
    return Math.hypot(px - x1, py - y1);
  }

  let t = ((px - x1) * dx + (py - y1) * dy) / lengthSquared;
  t = Math.max(0, Math.min(1, t));

  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function colorAt(x, y, maskable) {
  // Keep content inside the maskable safe zone (center 80% of the canvas).
  const scale = maskable ? 0.8 : 1;
  const px = 0.5 + (x - 0.5) * scale;
  const py = 0.5 + (y - 0.5) * scale;

  let color = BACKGROUND;

  for (const bar of BARS) {
    const halfWidth = bar.width / 2;
    const distance = pointToSegmentDistance(
      px,
      py,
      bar.center,
      bar.top,
      bar.center,
      bar.bottom
    );

    if (distance <= halfWidth) {
      color = CREAM;
      break;
    }
  }

  const accentDistance = Math.hypot(px - ACCENT.x, py - ACCENT.y);
  if (accentDistance <= ACCENT.radius) color = AMBER;

  return color;
}

function renderIcon(size, maskable) {
  const samples = 4;
  const pixels = Buffer.alloc(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let red = 0;
      let green = 0;
      let blue = 0;

      for (let sampleY = 0; sampleY < samples; sampleY += 1) {
        for (let sampleX = 0; sampleX < samples; sampleX += 1) {
          const xRatio = (x + (sampleX + 0.5) / samples) / size;
          const yRatio = (y + (sampleY + 0.5) / samples) / size;
          const [r, g, b] = colorAt(xRatio, yRatio, maskable);
          red += r;
          green += g;
          blue += b;
        }
      }

      const count = samples * samples;
      const offset = (y * size + x) * 4;
      pixels[offset] = Math.round(red / count);
      pixels[offset + 1] = Math.round(green / count);
      pixels[offset + 2] = Math.round(blue / count);
      pixels[offset + 3] = 255;
    }
  }

  return encodePNG(size, size, pixels);
}

function writeIcon(name, buffer) {
  fs.writeFileSync(path.join(OUT_DIR, name), buffer);
  console.log("icons/" + name + " (" + buffer.length + " bytes)");
}

fs.mkdirSync(OUT_DIR, { recursive: true });
writeIcon("icon-192.png", renderIcon(192, false));
writeIcon("icon-512.png", renderIcon(512, false));
writeIcon("icon-maskable-512.png", renderIcon(512, true));
writeIcon("apple-touch-icon.png", renderIcon(180, false));