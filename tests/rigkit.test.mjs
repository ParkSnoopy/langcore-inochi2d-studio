import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import {
  alphaBounds,
  chromaKeyGreen,
  detectFakeCheckerboard,
  extractLayerAlpha,
  hasNativeAlpha,
  isJpegBuffer,
  keepLargestComponents,
  loadRequiredPng,
  removeGeminiWatermark,
  removeSmallIslands,
  splitAiEyeLayers,
} from '../scripts/rigkit/index.mjs';

function sheet(w, h, paint) {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const [r, g, b, a = 255] = paint(x, y);
      png.data[i] = r;
      png.data[i + 1] = g;
      png.data[i + 2] = b;
      png.data[i + 3] = a;
    }
  }
  return png;
}

const px = (png, x, y) => {
  const i = (y * png.width + x) * 4;
  return Array.from(png.data.subarray(i, i + 4));
};

// 32x32 sheet: skin square at 10..21 inside 4px lineart (6..25), then a 1px JPEG fringe ring
// at 5..26 that mixes the lineart with `keyShare` of the #00FF00 key, on #00FF00.
// Default: dark lineart -> dark olive fringe. Blue lineart -> dark teal fringe (g < b), the case
// a plain greenness test misses (seen on real Nano Banana 3 JPEG output).
const KEY = [0, 255, 0];
const mixWithKey = (c, k) => c.map((v, j) => Math.round(v * (1 - k) + KEY[j] * k));
function greenSheetWithJpegFringe(line = [30, 30, 40], keyShare = 0.25) {
  const fringe = mixWithKey(line, keyShare);
  return sheet(32, 32, (x, y) => {
    const inside = (lo, hi) => x >= lo && x <= hi && y >= lo && y <= hi;
    if (inside(10, 21)) return [240, 200, 180];
    if (inside(6, 25)) return line;
    if (inside(5, 26)) return fringe;
    return KEY;
  });
}

test('native RGBA sheets pass through byte-for-byte', () => {
  const src = sheet(16, 16, (x, y) =>
    x >= 4 && x < 12 && y >= 4 && y < 12 ? [10, 200, 30, x === 4 ? 128 : 255] : [0, 0, 0, 0]
  );
  assert.equal(hasNativeAlpha(src), true);
  const out = extractLayerAlpha(src);
  assert.notEqual(out, src);
  assert.deepEqual(out.data, src.data);
  assert.deepEqual(alphaBounds(out), { minX: 4, minY: 4, maxX: 11, maxY: 11 });
});

// Measured half-profile of a native download: full width and 30%-alpha core.
function withSparkle(src, right, bottom) {
  const widths = [2, 4, 4, 4, 6, 6, 8, 8, 10, 10, 12, 14, 16, 16, 18, 20, 24, 26, 28, 32, 36, 40, 46, 48];
  const core = [0, 2, 2, 2, 4, 4, 6, 6, 8, 8, 10, 11, 12, 14, 16, 18, 20, 22, 25, 28, 32, 36, 40, 46];
  const out = new PNG({ width: src.width, height: src.height });
  src.data.copy(out.data);
  for (let y = 0; y < 48; y++) {
    const row = Math.min(y, 47 - y);
    const start = (src.height - bottom - 48 + y) * src.width + src.width - right - 24 - widths[row] / 2;
    const edge = Math.floor((widths[row] - core[row]) / 2);
    for (let x = 0; x < widths[row]; x++) {
      const alpha = x >= edge && x < edge + core[row] ? 77 : 5;
      out.data.set([255, 255, 255, alpha], 4 * (start + x));
    }
  }
  return out;
}

test('native extraction removes only the isolated Gemini mark before computing crop bounds', () => {
  const art = sheet(640, 720, (x, y) => x < 180 && y < 240 ? [42, 24, 9, 255] : [0, 0, 0, 0]);
  for (const [right, bottom] of [[96, 96], [14, 70]]) {
    const src = withSparkle(art, right, bottom);
    // A near-transparent tip can decode below 250 even on a white mark.
    const tip = (src.height - bottom - 48) * src.width + src.width - right - 25;
    src.data.set([235, 235, 235, 12], 4 * tip);
    const original = Buffer.from(src.data);
    const out = extractLayerAlpha(src, { mode: 'native' });
    assert.deepEqual(alphaBounds(out), alphaBounds(art));
    assert.deepEqual(out.data, art.data);
    assert.deepEqual(src.data, original);
    assert.equal(removeGeminiWatermark(out), out);
  }
});

test('overlapping artwork, opaque stars and off-corner lookalikes are never erased', () => {
  const blank = sheet(320, 320, () => [0, 0, 0, 0]);
  const overlap = withSparkle(blank, 10, 10);
  overlap.data.set([212, 94, 16, 255], 4 * (286 * 320 + 286));
  const adjacent = withSparkle(blank, 10, 10);
  adjacent.data.set([210, 102, 50, 16], 4 * (286 * 320 + 310));
  const opaque = withSparkle(blank, 10, 10);
  for (let i = 3; i < opaque.data.length; i += 4) if (opaque.data[i]) opaque.data[i] = 255;
  const tinted = withSparkle(blank, 10, 10);
  tinted.data.set([235, 235, 235, 77], 4 * (286 * 320 + 286));
  for (const src of [overlap, adjacent, opaque, tinted, withSparkle(blank, 150, 150)]) {
    assert.deepEqual(extractLayerAlpha(src).data, src.data);
  }
});

test('eye splitting keeps real lower-right pixels next to a detached mark', () => {
  const eyes = sheet(320, 320, (x, y) =>
    y > 110 && y < 130 && Math.abs(x - 160) >= 40 && Math.abs(x - 160) <= 70
      ? [40, 60, 80, 255] : [0, 0, 0, 0]);
  const art = sheet(320, 320, (x, y) => x > 309 && y > 309 ? [250, 240, 230, 128] : [0, 0, 0, 0]);
  const { eyeL } = splitAiEyeLayers({ sclera: eyes, iris: eyes, lashesUpper: eyes,
    lashesLower: eyes, highlights: withSparkle(art, 16, 16) });
  assert.deepEqual(eyeL.hlSubPng.data, art.data);
});

test('opaque #00FF00 sheets fall back to the chroma key', () => {
  const src = greenSheetWithJpegFringe();
  assert.equal(hasNativeAlpha(src), false);
  const out = extractLayerAlpha(src);
  assert.deepEqual(out.data, chromaKeyGreen(src).data);
  assert.equal(px(out, 0, 0)[3], 0);
  assert.equal(px(out, 31, 31)[3], 0);
  assert.deepEqual(px(out, 15, 15), [240, 200, 180, 255]);
});

// 15% olive stays under the first pass's g > 70 gate, so only the unmix pass can catch it.
for (const [name, line, keyShare] of [
  ['dark-olive', [30, 30, 40], 0.15],
  ['dark-teal (blue lineart)', [20, 50, 170], 0.25],
]) {
  test(`chroma key unmixes the ${name} JPEG fringe`, () => {
    const out = chromaKeyGreen(greenSheetWithJpegFringe(line, keyShare));
    const lo = Math.round(255 * (1 - keyShare)) - 25, hi = Math.round(255 * (1 - keyShare)) + 25;
    for (const [x, y] of [[5, 15], [26, 15], [15, 5], [15, 26]]) {
      const [r, g, b, a] = px(out, x, y);
      assert.ok(a >= lo && a <= hi, `fringe at ${x},${y} alpha should be in ${lo}..${hi}, got ${a}`);
      assert.ok(Math.abs(r - line[0]) + Math.abs(g - line[1]) + Math.abs(b - line[2]) < 30,
        `fringe at ${x},${y} should decontaminate to the lineart color ${line}, got ${[r, g, b]}`);
    }
    assert.deepEqual(px(out, 7, 15), [...line, 255]);
    assert.deepEqual(px(out, 15, 15), [240, 200, 180, 255]);
  });
}

test('mode native refuses opaque sheets, mode chroma always keys', () => {
  const src = greenSheetWithJpegFringe();
  assert.throws(() => extractLayerAlpha(src, { mode: 'native' }), /no native alpha/);
  const rgba = sheet(8, 8, (x) => (x < 4 ? [0, 255, 0, 0] : [0, 255, 0, 255]));
  assert.equal(px(extractLayerAlpha(rgba, { mode: 'chroma' }), 6, 6)[3], 0);
});

test('a painted checkerboard is rejected instead of keyed', () => {
  const fake = sheet(64, 64, (x, y) => {
    if (x > 20 && x < 44 && y > 20 && y < 44) return [240, 200, 180];
    return ((x >> 3) + (y >> 3)) % 2 ? [255, 255, 255] : [204, 204, 204];
  });
  assert.equal(detectFakeCheckerboard(fake), true);
  assert.throws(() => extractLayerAlpha(fake, { label: 'hair.png' }), /hair\.png has a painted checkerboard/);
  const white = sheet(64, 64, () => [255, 255, 255]);
  assert.equal(detectFakeCheckerboard(white), false);
  assert.equal(detectFakeCheckerboard(greenSheetWithJpegFringe()), false);
});

test('loadRequiredPng names JPEG data even behind a .png extension', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rigkit-'));
  try {
    fs.writeFileSync(path.join(dir, 'sheet.png'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]));
    assert.equal(isJpegBuffer(fs.readFileSync(path.join(dir, 'sheet.png'))), true);
    assert.throws(() => loadRequiredPng(dir, 'sheet.png'), /JPEG data/);
    fs.writeFileSync(path.join(dir, 'ok.png'), PNG.sync.write(sheet(4, 4, () => [0, 0, 0, 0])));
    assert.equal(hasNativeAlpha(loadRequiredPng(dir, 'ok.png', 4, 4)), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('removeSmallIslands and keepLargestComponents strip stray speckles', () => {
  const src = sheet(20, 20, (x, y) => {
    if (x >= 4 && x <= 11 && y >= 4 && y <= 11) return [50, 80, 90, 255]; // 64px main blob
    if (x === 1 && y === 1) return [50, 80, 90, 255]; // 1px speckle
    if (x >= 16 && x <= 17 && y >= 16 && y <= 17) return [50, 80, 90, 255]; // 4px speckle
    return [0, 0, 0, 0];
  });
  const cleaned = removeSmallIslands(src, 10);
  assert.equal(px(cleaned, 1, 1)[3], 0);
  assert.equal(px(cleaned, 16, 16)[3], 0);
  assert.equal(px(cleaned, 6, 6)[3], 255);

  const largest = keepLargestComponents(src, 1);
  assert.equal(px(largest, 1, 1)[3], 0);
  assert.equal(px(largest, 16, 16)[3], 0);
  assert.equal(px(largest, 6, 6)[3], 255);
});
