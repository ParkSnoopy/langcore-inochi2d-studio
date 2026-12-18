import fs from 'fs';
import path from 'path';
import { PNG } from 'pngjs';

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

export function interpPiecewise(y, pts) {
  if (y <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (y <= pts[i][0]) {
      const t = (y - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]);
      return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t;
    }
  }
  return pts[pts.length - 1][1];
}

export function createEmpty(w, h) {
  const p = new PNG({ width: w, height: h });
  p.data.fill(0);
  return p;
}

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];

/** True when the buffer is JPEG data, whatever its file extension says. */
export function isJpegBuffer(buf) {
  return buf.length >= 3 && JPEG_SIGNATURE.every((b, i) => buf[i] === b);
}

export function loadRequiredPng(dir, filename, expectedW, expectedH) {
  const full = path.join(dir, filename);
  if (!fs.existsSync(full)) {
    throw new Error(`Missing required source sheet: ${full}`);
  }
  const buf = fs.readFileSync(full);
  if (isJpegBuffer(buf)) {
    throw new Error(
      `${filename} is JPEG data (no alpha channel, 4:2:0 chroma smear). Regenerate it with the Nano Banana 3 ` +
        'transparent-PNG prompt (see nb3-part-decomposition.md), or convert a #00FF00 sheet to PNG before keying.'
    );
  }
  const png = PNG.sync.read(buf);
  if (expectedW && expectedH && (png.width !== expectedW || png.height !== expectedH)) {
    throw new Error(`Expected ${expectedW}x${expectedH} for ${filename}, got ${png.width}x${png.height}`);
  }
  return png;
}

/**
 * Validate all required source files BEFORE touching any output directory.
 * Guarantees idempotent, non-destructive runs (P0 fix: never delete published parts on missing input).
 */
export function assertSourcesExist(srcDir, requiredFiles) {
  const missing = requiredFiles.filter((f) => !fs.existsSync(path.join(srcDir, f)));
  if (missing.length > 0) {
    throw new Error(
      `Source directory "${srcDir}" is missing ${missing.length} required sheet(s): ${missing.join(', ')}. Existing published assets were NOT modified.`
    );
  }
}

/**
 * Tight bounding box of pixels whose alpha is above `threshold`, or null when the sheet is empty.
 * Use it to compare a layer sheet against the master sheet before rigging.
 */
export function alphaBounds(png, threshold = 6) {
  const { width: W, height: H, data } = png;
  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (data[(y * W + x) * 4 + 3] > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return maxX < minX ? null : { minX, minY, maxX, maxY };
}

/**
 * Zero RGBA of pixels whose alpha is at or below `threshold` so stray faint dust
 * does not inflate tight bounding boxes. Returns the number of dust pixels cleared
 * (pixels with 1 <= alpha <= threshold).
 */
export function cleanAlphaDust(png, threshold = 7) {
  const { data } = png;
  let cleaned = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a <= threshold) {
      if (a > 0) cleaned++;
      data[i] = 0;
      data[i + 1] = 0;
      data[i + 2] = 0;
      data[i + 3] = 0;
    }
  }
  return cleaned;
}

function clonePng(src) {
  const copy = new PNG({ width: src.width, height: src.height });
  src.data.copy(copy.data);
  return copy;
}

function validateLogicalBounds(bounds, id) {
  if (
    !bounds ||
    typeof bounds !== 'object' ||
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !Number.isFinite(bounds.w) ||
    !Number.isFinite(bounds.h) ||
    bounds.w <= 0 ||
    bounds.h <= 0
  ) {
    throw new Error(`Invalid logical bounds for part "${id}": expected finite { x, y, w > 0, h > 0 }`);
  }
}

/**
 * Save a native-resolution part crop to `stagePartsDir/<id>.png` without downsampling to logical canvas resolution.
 * When `autoCropNative` is true, tight-crops native pixels and maps the cropped rectangle proportionally onto `logicalBounds`.
 */
export function saveNativePart(
  stagePartsDir,
  id,
  nativePng,
  logicalBounds,
  { cleanDust = false, dustThreshold = 7, autoCropNative = false, pad = 2 } = {}
) {
  if (!nativePng || !nativePng.data || nativePng.width <= 0 || nativePng.height <= 0) {
    throw new Error(`Invalid nativePng for part "${id}"`);
  }
  validateLogicalBounds(logicalBounds, id);

  let workPng = nativePng;
  let cleanedPixels = 0;
  if (cleanDust) {
    workPng = clonePng(nativePng);
    cleanedPixels = cleanAlphaDust(workPng, dustThreshold);
  }

  let outPng = workPng;
  let outBounds = {
    x: Number(logicalBounds.x),
    y: Number(logicalBounds.y),
    w: Number(logicalBounds.w),
    h: Number(logicalBounds.h),
  };

  if (autoCropNative) {
    const ab = alphaBounds(workPng, cleanDust ? dustThreshold : 6);
    if (ab) {
      const nx0 = Math.max(0, ab.minX - pad);
      const ny0 = Math.max(0, ab.minY - pad);
      const nx1 = Math.min(workPng.width - 1, ab.maxX + pad);
      const ny1 = Math.min(workPng.height - 1, ab.maxY + pad);
      const ncw = Math.max(2, nx1 - nx0 + 1);
      const nch = Math.max(2, ny1 - ny0 + 1);
      const cropped = new PNG({ width: ncw, height: nch });
      for (let y = 0; y < nch; y++) {
        for (let x = 0; x < ncw; x++) {
          const si = ((ny0 + y) * workPng.width + (nx0 + x)) * 4;
          const di = (y * ncw + x) * 4;
          cropped.data[di] = workPng.data[si];
          cropped.data[di + 1] = workPng.data[si + 1];
          cropped.data[di + 2] = workPng.data[si + 2];
          cropped.data[di + 3] = workPng.data[si + 3];
        }
      }
      const scaleX = logicalBounds.w / workPng.width;
      const scaleY = logicalBounds.h / workPng.height;
      outPng = cropped;
      outBounds = {
        x: Number((logicalBounds.x + nx0 * scaleX).toFixed(2)),
        y: Number((logicalBounds.y + ny0 * scaleY).toFixed(2)),
        w: Number(Math.max(1, ncw * scaleX).toFixed(2)),
        h: Number(Math.max(1, nch * scaleY).toFixed(2)),
      };
    }
  }

  fs.mkdirSync(stagePartsDir, { recursive: true });
  fs.writeFileSync(path.join(stagePartsDir, `${id}.png`), PNG.sync.write(outPng));
  return {
    bounds: outBounds,
    width: outPng.width,
    height: outPng.height,
    cleanedPixels,
  };
}

/**
 * True when the sheet carries real transparency: at least `minTransparentRatio` of its pixels
 * have alpha 0. pngjs decodes RGB PNGs with alpha 255 everywhere, so those return false.
 */
export function hasNativeAlpha(src, { minTransparentRatio = 0.01 } = {}) {
  const NPX = src.width * src.height;
  if (!NPX) return false;
  let transparent = 0;
  for (let i = 3; i < src.data.length; i += 4) {
    if (src.data[i] === 0) transparent++;
  }
  return transparent / NPX >= minTransparentRatio;
}

/**
 * True when an opaque sheet has a painted grey/white checkerboard instead of real alpha,
 * the usual failure when a prompt says "transparent" and the model draws the editor grid.
 * Looks at the outer border: it must be almost all light neutral pixels in two distinct tones.
 */
export function detectFakeCheckerboard(src) {
  const { width: W, height: H, data } = src;
  if (W < 8 || H < 8) return false;
  let total = 0, neutral = 0, light = 0, mid = 0, transitions = 0;
  let prevTone = -1;
  const visit = (x, y) => {
    const i = (y * W + x) * 4;
    if (data[i + 3] < 250) return;
    total++;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
    if (hi - lo > 12 || lo < 150) { prevTone = -1; return; }
    neutral++;
    const tone = lo >= 244 ? 1 : 0;
    if (tone) light++; else mid++;
    if (prevTone !== -1 && tone !== prevTone) transitions++;
    prevTone = tone;
  };
  for (let x = 0; x < W; x++) visit(x, 0);
  prevTone = -1;
  for (let x = 0; x < W; x++) visit(x, H - 1);
  prevTone = -1;
  for (let y = 0; y < H; y++) visit(0, y);
  prevTone = -1;
  for (let y = 0; y < H; y++) visit(W - 1, y);
  if (total === 0) return false;
  return (
    neutral / total >= 0.9 &&
    light / total >= 0.2 &&
    mid / total >= 0.2 &&
    transitions >= 8
  );
}

function computeEdgeDistanceMap(rgba, width, height, edgeRing, transparentThreshold) {
  const NPX = width * height;
  const dist = new Uint8Array(NPX).fill(255);
  let frontier = [];
  for (let p = 0; p < NPX; p++) {
    if (rgba[p * 4 + 3] <= transparentThreshold) {
      dist[p] = 0;
      frontier.push(p);
    }
  }
  for (let d = 1; d <= edgeRing && frontier.length; d++) {
    const next = [];
    for (const p of frontier) {
      const x = p % width;
      const y = (p - x) / width;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          const q = yy * width + xx;
          if (dist[q] === 255) {
            dist[q] = d;
            next.push(q);
          }
        }
      }
    }
    frontier = next;
  }
  return dist;
}

/**
 * Generalized edge color decontamination (foreground color estimation + matte unmixing).
 *
 * Estimates the local interior foreground color `F` from nearby opaque interior pixels, projects
 * each edge pixel `C` onto the `keyRgb -> F` segment, and removes key-color bleed (e.g. white-matte
 * halos `[255, 255, 255]` around dark contours or chroma-key JPEG fringes `[0, 255, 0]`).
 *
 * By default (`updateAlpha: false`, `maxAlpha: 250`), only semi-transparent edge pixels within
 * `edgeRing` of transparent pixels have their straight RGB unmixed, leaving interior opaque pixels
 * bit-for-bit untouched. Pass `updateAlpha: true` and `maxAlpha: 255` for opaque chroma-key fringes.
 */
export function decontaminateEdges(
  rgba,
  width,
  height,
  {
    keyRgb = [255, 255, 255],
    edgeRing = 3,
    fgRadius = edgeRing + 2,
    transparentThreshold = 4,
    minAlpha = 1,
    maxAlpha = 250,
    interiorAlpha = 250,
    minKeyDist = 60,
    maxProjection = 0.97,
    residualRatio = 0.35,
    residualBias = 12,
    minUnmixDenom = 0.35,
    updateAlpha = false,
    inPlace = true,
    dist: precomputedDist = null,
  } = {}
) {
  const NPX = width * height;
  if (!rgba || rgba.length < NPX * 4) {
    throw new Error(`decontaminateEdges: expected rgba buffer of at least ${NPX * 4} bytes`);
  }
  const out = inPlace ? rgba : new Uint8Array(rgba);
  const dist =
    precomputedDist ?? computeEdgeDistanceMap(out, width, height, edgeRing, transparentThreshold);
  const kR = keyRgb[0];
  const kG = keyRgb[1];
  const kB = keyRgb[2];
  const minKeyDistSq = minKeyDist * minKeyDist;

  for (let p = 0; p < NPX; p++) {
    const d = dist[p];
    if (d === 0 || d > edgeRing) continue;
    const i = p * 4;
    let a = out[i + 3];
    if (a < minAlpha || a > maxAlpha) continue;
    let r = out[i];
    let g = out[i + 1];
    let b = out[i + 2];

    const x = p % width;
    const y = (p - x) / width;
    let fr = 0, fg = 0, fb = 0, fn = 0;
    let fbR = 0, fbG = 0, fbB = 0, fbN = 0;

    for (let dy = -fgRadius; dy <= fgRadius; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= height) continue;
      for (let dx = -fgRadius; dx <= fgRadius; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= width) continue;
        const q = yy * width + xx;
        const qa = out[q * 4 + 3];
        if (qa < interiorAlpha) continue;
        if (dist[q] === 255) {
          fr += out[q * 4];
          fg += out[q * 4 + 1];
          fb += out[q * 4 + 2];
          fn++;
        } else if (!updateAlpha && dist[q] > d) {
          fbR += out[q * 4];
          fbG += out[q * 4 + 1];
          fbB += out[q * 4 + 2];
          fbN++;
        }
      }
    }

    if (fn === 0 && fbN > 0) {
      fr = fbR;
      fg = fbG;
      fb = fbB;
      fn = fbN;
    }
    if (!fn) continue;

    fr /= fn;
    fg /= fn;
    fb /= fn;
    const vr = fr - kR;
    const vg = fg - kG;
    const vb = fb - kB;
    const len2 = vr * vr + vg * vg + vb * vb;
    if (len2 <= minKeyDistSq) continue;

    const cr = r - kR;
    const cg = g - kG;
    const cb = b - kB;
    const t = (cr * vr + cg * vg + cb * vb) / len2;
    const er = cr - t * vr;
    const eg = cg - t * vg;
    const eb = cb - t * vb;
    const residual = Math.sqrt(er * er + eg * eg + eb * eb);

    // Only trust the projection when C really lies near the K->F segment.
    if (t >= maxProjection || residual >= residualRatio * Math.sqrt(len2) + residualBias) {
      continue;
    }

    const af = clamp(t, 0, 1);
    if (updateAlpha) {
      const na = Math.round(255 * af);
      if (na < a) {
        a = na;
        if (af > 0.02) {
          r = clamp(Math.round((r - (1 - af) * kR) / af), 0, 255);
          g = clamp(Math.round((g - (1 - af) * kG) / af), 0, 255);
          b = clamp(Math.round((b - (1 - af) * kB) / af), 0, 255);
        }
      }
    } else {
      const denom = Math.max(af, minUnmixDenom);
      r = clamp(Math.round(fr + er / denom), 0, 255);
      g = clamp(Math.round(fg + eg / denom), 0, 255);
      b = clamp(Math.round(fb + eb / denom), 0, 255);
    }

    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = a;
  }

  return out;
}

/**
 * Pure Chroma-Green Key (#00FF00) with smooth anti-aliased alpha, green despill, and
 * edge decontamination for JPEG 4:2:0 sheets.
 *
 * Pass 1 keys clear background and gives anti-aliased pixels a soft alpha.
 * Pass 2 measures the distance (up to 3px) from the keyed background, so it also reaches
 * the pixels that JPEG 4:2:0 chroma subsampling smears into lineart (dark olive, dark teal).
 * Pass 3 estimates the local foreground color from pixels further inside, unmixes each edge
 * pixel against it and the measured key color (green share becomes transparency, green removed),
 * then despills whatever green tint is left, strongest next to the background.
 */
export function chromaKeyGreen(src) {
  const W = src.width;
  const H = src.height;
  const NPX = W * H;
  const out = createEmpty(W, H);
  const keyMask = new Uint8Array(NPX);
  let keyR = 0, keyG = 0, keyB = 0, keyN = 0;

  for (let p = 0; p < NPX; p++) {
    const i = p * 4;
    let r = src.data[i];
    let g = src.data[i + 1];
    let b = src.data[i + 2];
    const maxRB = r > b ? r : b;
    const greenness = g - maxRB;
    if (greenness >= 58 && g >= 135) {
      keyMask[p] = 1;
      keyR += r; keyG += g; keyB += b; keyN++;
      continue;
    }
    let a = 255;
    if (greenness > 14 && g > 70) {
      const k = smoothstep(14, 58, greenness);
      a = Math.round(255 * (1 - k));
      if (a <= 4) {
        keyMask[p] = 1;
        continue;
      }
      const limitG = Math.min(g, Math.round(maxRB * 0.98 + 4));
      g = Math.round(g * (1 - k * 0.92) + limitG * (k * 0.92));
      if (a < 235) {
        const af = a / 255;
        g = clamp(Math.round((g - 255 * (1 - af) * 0.55) / Math.max(0.25, af)), 0, maxRB + 6);
      }
    }
    out.data[i] = r;
    out.data[i + 1] = g;
    out.data[i + 2] = b;
    out.data[i + 3] = a;
  }

  // Chebyshev distance from keyed background, capped at EDGE_RING (0 = background, 255 = far).
  const EDGE_RING = 3;
  const dist = new Uint8Array(NPX).fill(255);
  let frontier = [];
  for (let p = 0; p < NPX; p++) {
    if (keyMask[p]) {
      dist[p] = 0;
      frontier.push(p);
    }
  }
  for (let d = 1; d <= EDGE_RING && frontier.length; d++) {
    const next = [];
    for (const p of frontier) {
      const x = p % W;
      const y = (p - x) / W;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          const q = yy * W + xx;
          if (dist[q] === 255) {
            dist[q] = d;
            next.push(q);
          }
        }
      }
    }
    frontier = next;
  }

  const kR = keyN ? keyR / keyN : 0;
  const kG = keyN ? keyG / keyN : 255;
  const kB = keyN ? keyB / keyN : 0;
  const DESPILL_KEEP = [0, 0.25, 0.5, 0.75];

  decontaminateEdges(out.data, W, H, {
    keyRgb: [kR, kG, kB],
    edgeRing: 2,
    fgRadius: EDGE_RING + 2,
    minAlpha: 1,
    maxAlpha: 255,
    interiorAlpha: 255,
    updateAlpha: true,
    inPlace: true,
    dist,
  });

  for (let p = 0; p < NPX; p++) {
    const d = dist[p];
    if (d === 0 || d > EDGE_RING) continue;
    const i = p * 4;
    if (out.data[i + 3] === 0) continue;
    const r = out.data[i];
    let g = out.data[i + 1];
    const b = out.data[i + 2];
    const maxRB = r > b ? r : b;
    if (g > maxRB + 4) {
      g = Math.round(maxRB + (g - maxRB) * DESPILL_KEEP[d]);
      out.data[i + 1] = g;
    }
  }
  return out;
}

// Horizontal spans of the native 48px Gemini sparkle, from its tip to the
// middle, including the antialiased edge. The lower half mirrors the upper.
const SPARKLE_WIDTHS = [2, 4, 4, 4, 6, 6, 8, 8, 10, 10, 12, 14, 16, 16, 18, 20, 24, 26, 28, 32, 36, 40, 46, 48];

/** Return the original on uncertainty, otherwise a copy with just the isolated mark cleared. */
export function removeGeminiWatermark(src) {
  const { width, height } = src;
  // Original sheets have a 96px inset. Cropping a part can change either margin.
  const size = Math.min(160, Math.floor(width / 4), Math.floor(height / 4));
  if (size < 50) return src;
  const corner = createEmpty(size, size);
  PNG.bitblt(src, corner, width - size, height - size, size, size, 0, 0);

  // Some downloads contain scattered alpha 1–3 noise. Leave it untouched.
  const matches = findConnectedComponents(corner, 4).filter(({ minX, maxX, minY, maxY, pixels }) => {
    if (minX === 0 || minY === 0 || maxX === size - 1 || maxY === size - 1) return false;
    if (maxX - minX !== 47 || maxY - minY !== 47 || pixels.length !== 876) return false;
    let solid = 0;
    for (const p of pixels) {
      const x = p % size - minX, y = Math.floor(p / size) - minY;
      if (Math.abs(x - 23.5) >= SPARKLE_WIDTHS[Math.min(y, 47 - y)] / 2) return false;
      const i = p * 4, a = corner.data[i + 3];
      // Unpremultiplication magnifies rounding on faint edges. Allow one
      // channel step of error relative to white at the pixel's opacity.
      const minChannel = Math.min(corner.data[i], corner.data[i + 1], corner.data[i + 2]);
      if (a > 79 || (255 - minChannel) * a > 255) return false;
      if (a >= 75) solid++;
    }
    // The white center has 30% opacity. Reject artwork touching or covering it.
    return solid === 744;
  });
  if (matches.length !== 1) return src;

  const out = new PNG({ width, height });
  src.data.copy(out.data);
  for (const p of matches[0].pixels) {
    const i = ((height - size + Math.floor(p / size)) * width + width - size + p % size) * 4;
    out.data.fill(0, i, i + 4);
  }
  return out;
}

/**
 * Turn one Nano Banana 3 layer sheet into an RGBA layer.
 *
 * mode 'auto' (default): copy native alpha without re-keying, excluding isolated Gemini marks;
 *   opaque sheets go through chromaKeyGreen. A painted checkerboard throws, because keying it
 *   would bake the grid into the part.
 * mode 'native': require real alpha, throw otherwise.
 * mode 'chroma': always chroma-key (the previous behaviour).
 */
export function extractLayerAlpha(src, { mode = 'auto', minTransparentRatio = 0.01, label = 'sheet' } = {}) {
  if (mode === 'chroma') return chromaKeyGreen(src);
  if (hasNativeAlpha(src, { minTransparentRatio })) {
    const cleaned = removeGeminiWatermark(src);
    if (cleaned !== src) return cleaned;
    const out = new PNG({ width: src.width, height: src.height });
    src.data.copy(out.data);
    return out;
  }
  if (detectFakeCheckerboard(src)) {
    throw new Error(
      `${label} has a painted checkerboard instead of real transparency. Regenerate it with the ` +
        '"true alpha channel, no checkerboard grid" prompt, or fall back to a #00FF00 sheet.'
    );
  }
  if (mode === 'native') {
    throw new Error(`${label} has no native alpha (fewer than ${minTransparentRatio * 100}% transparent pixels).`);
  }
  return chromaKeyGreen(src);
}

/**
 * Atomic pack writer: stages parts, avatar, and schema:2 rig.json into a temporary directory,
 * verifies every referenced PNG exists, and swaps into targetDir atomically.
 */
export function createAtomicPackWriter(targetDir, packId, width, height, logicalScale = 1) {
  const parentDir = path.dirname(targetDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const stageDir = path.join(parentDir, `.${packId}.staging.${process.pid}.${Date.now()}`);
  const stagePartsDir = path.join(stageDir, 'parts');
  fs.mkdirSync(stagePartsDir, { recursive: true });

  const partsMeta = [];
  const compositePng = createEmpty(width, height);
  let nextZ = 0;

  function cropAndSave(png, id, pad = 2) {
    let { minX, minY, maxX, maxY } = alphaBounds(png, 6) ?? { minX: 0, minY: 0, maxX: -1, maxY: -1 };
    if (maxX < minX || maxY < minY) {
      minX = Math.floor(width / 2) - 1;
      minY = Math.floor(height / 4) - 1;
      maxX = minX + 3;
      maxY = minY + 3;
    }
    const x0 = Math.max(0, minX - pad);
    const y0 = Math.max(0, minY - pad);
    const x1 = Math.min(width - 1, maxX + pad);
    const y1 = Math.min(height - 1, maxY + pad);
    const cw = Math.max(2, x1 - x0 + 1);
    const ch = Math.max(2, y1 - y0 + 1);
    const cropped = new PNG({ width: cw, height: ch });
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const si = ((y0 + y) * width + (x0 + x)) * 4;
        const di = (y * cw + x) * 4;
        cropped.data[di] = png.data[si];
        cropped.data[di + 1] = png.data[si + 1];
        cropped.data[di + 2] = png.data[si + 2];
        cropped.data[di + 3] = png.data[si + 3];
      }
    }
    fs.writeFileSync(path.join(stagePartsDir, `${id}.png`), PNG.sync.write(cropped));
    const s = logicalScale || 1;
    return {
      x: Number((x0 / s).toFixed(2)),
      y: Number((y0 / s).toFixed(2)),
      w: Number((cw / s).toFixed(2)),
      h: Number((ch / s).toFixed(2)),
    };
  }

  function compositeBounded(srcPng, dstBounds, opacity) {
    const x0 = Math.max(0, Math.floor(dstBounds.x));
    const y0 = Math.max(0, Math.floor(dstBounds.y));
    const x1 = Math.min(width - 1, Math.ceil(dstBounds.x + dstBounds.w) - 1);
    const y1 = Math.min(height - 1, Math.ceil(dstBounds.y + dstBounds.h) - 1);
    for (let y = y0; y <= y1; y++) {
      const v = (y + 0.5 - dstBounds.y) / dstBounds.h;
      if (v < 0 || v >= 1) continue;
      const sy = Math.min(srcPng.height - 1, Math.floor(v * srcPng.height));
      for (let x = x0; x <= x1; x++) {
        const u = (x + 0.5 - dstBounds.x) / dstBounds.w;
        if (u < 0 || u >= 1) continue;
        const sx = Math.min(srcPng.width - 1, Math.floor(u * srcPng.width));
        const si = (sy * srcPng.width + sx) * 4;
        const sa = (srcPng.data[si + 3] / 255) * opacity;
        if (sa <= 0.001) continue;
        const di = (y * width + x) * 4;
        const da = compositePng.data[di + 3] / 255;
        const oa = sa + da * (1 - sa);
        compositePng.data[di] = Math.round((srcPng.data[si] * sa + compositePng.data[di] * da * (1 - sa)) / oa);
        compositePng.data[di + 1] = Math.round((srcPng.data[si + 1] * sa + compositePng.data[di + 1] * da * (1 - sa)) / oa);
        compositePng.data[di + 2] = Math.round((srcPng.data[si + 2] * sa + compositePng.data[di + 2] * da * (1 - sa)) / oa);
        compositePng.data[di + 3] = Math.round(oa * 255);
      }
    }
  }

  function registerPart({
    id,
    name,
    nameZh,
    group,
    png,
    nativePng,
    bounds: logicalBounds,
    pivotPx,
    meshCols = 8,
    meshRows = 8,
    clipBy,
    grip,
    opacity = 1,
    visible = true,
    includeInSanity = true,
    cleanDust = false,
    dustThreshold = 7,
    autoCropNative = false,
    physicsScale,
    attach,
    overBangs,
    hairMode,
    angleOpacity,
    zShiftByAngleX,
    glowOverlay,
    glowPhase,
  }) {
    let bounds;
    let sanitySheet = null;
    let sanityNative = null;

    if (nativePng !== undefined) {
      if (logicalBounds === undefined) {
        throw new Error(`registerPart("${id}"): nativePng requires logical bounds { x, y, w, h }`);
      }
      const saved = saveNativePart(stagePartsDir, id, nativePng, logicalBounds, {
        cleanDust,
        dustThreshold,
        autoCropNative,
      });
      bounds = saved.bounds;
      if (png !== undefined) {
        sanitySheet = png;
      } else {
        sanityNative = nativePng;
      }
    } else if (png !== undefined) {
      let workPng = png;
      if (cleanDust) {
        workPng = clonePng(png);
        cleanAlphaDust(workPng, dustThreshold);
      }
      bounds = cropAndSave(workPng, id, 2);
      sanitySheet = workPng;
    } else {
      throw new Error(`registerPart("${id}"): expected either png or nativePng + bounds`);
    }

    // Native pivots already use logical coordinates; sheet pivots use source pixels.
    const s = nativePng !== undefined ? 1 : logicalScale || 1;
    const meta = {
      id,
      name,
      nameZh,
      group,
      zIndex: nextZ++,
      pivot: [Number((pivotPx[0] / s).toFixed(2)), Number((pivotPx[1] / s).toFixed(2))],
      meshCols,
      meshRows,
      src: `./characters/${packId}/parts/${id}.png`,
      bounds,
      visible,
      opacity,
    };
    if (clipBy) meta.clipBy = clipBy;
    if (grip) meta.grip = { part: grip.part, at: [Number(grip.at[0].toFixed(2)), Number(grip.at[1].toFixed(2))] };
    if (physicsScale !== undefined) meta.physicsScale = physicsScale;
    if (attach !== undefined) meta.attach = attach;
    if (overBangs !== undefined) meta.overBangs = overBangs;
    if (hairMode !== undefined) meta.hairMode = hairMode;
    if (angleOpacity !== undefined) meta.angleOpacity = angleOpacity;
    if (zShiftByAngleX !== undefined) meta.zShiftByAngleX = zShiftByAngleX;
    if (glowOverlay !== undefined) meta.glowOverlay = glowOverlay;
    if (glowPhase !== undefined) meta.glowPhase = glowPhase;

    partsMeta.push(meta);
    if (includeInSanity && visible && opacity > 0) {
      if (sanitySheet) {
        for (let i = 0; i < width * height * 4; i += 4) {
          const sa = (sanitySheet.data[i + 3] / 255) * opacity;
          if (sa <= 0.001) continue;
          const da = compositePng.data[i + 3] / 255;
          const oa = sa + da * (1 - sa);
          compositePng.data[i] = Math.round((sanitySheet.data[i] * sa + compositePng.data[i] * da * (1 - sa)) / oa);
          compositePng.data[i + 1] = Math.round((sanitySheet.data[i + 1] * sa + compositePng.data[i + 1] * da * (1 - sa)) / oa);
          compositePng.data[i + 2] = Math.round((sanitySheet.data[i + 2] * sa + compositePng.data[i + 2] * da * (1 - sa)) / oa);
          compositePng.data[i + 3] = Math.round(oa * 255);
        }
      } else if (sanityNative) {
        const { x, y, w, h } = logicalBounds;
        const scale = logicalScale || 1;
        compositeBounded(sanityNative, {
          x: x * scale, y: y * scale, w: w * scale, h: h * scale,
        }, opacity);
      }
    }
  }

  function writeAvatar(avatarPng) {
    fs.writeFileSync(path.join(stageDir, 'avatar.png'), PNG.sync.write(avatarPng));
  }

  function commit(manifestHeader, sanityOutPath = null) {
    const sortedParts = [...partsMeta].sort((a, b) => a.zIndex - b.zIndex);
    const s = logicalScale || 1;
    const rig = {
      schema: 2,
      ...manifestHeader,
      canvasWidth: Math.round(width / s),
      canvasHeight: Math.round(height / s),
      parts: sortedParts,
    };
    fs.writeFileSync(path.join(stageDir, 'rig.json'), JSON.stringify(rig, null, 2));

    // Verify all parts exist before swapping
    for (const p of sortedParts) {
      const f = path.join(stagePartsDir, `${p.id}.png`);
      if (!fs.existsSync(f)) throw new Error(`Staging verification failed: missing ${f}`);
    }

    if (fs.existsSync(targetDir)) {
      const backupDir = path.join(parentDir, `.${packId}.backup.${process.pid}.${Date.now()}`);
      fs.renameSync(targetDir, backupDir);
      try {
        fs.renameSync(stageDir, targetDir);
      } catch (err) {
        fs.renameSync(backupDir, targetDir);
        throw err;
      }
      fs.rmSync(backupDir, { recursive: true, force: true });
    } else {
      fs.renameSync(stageDir, targetDir);
    }

    if (sanityOutPath) {
      fs.writeFileSync(sanityOutPath, PNG.sync.write(compositePng));
    }
    return rig;
  }

  function abort() {
    if (fs.existsSync(stageDir)) {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }

  return { registerPart, writeAvatar, commit, abort };
}

/**
 * Find 8-connected components of pixels with alpha >= alphaThreshold,
 * sorted descending by pixel count.
 */
export function findConnectedComponents(png, alphaThreshold = 20) {
  const { width: W, height: H, data } = png;
  const visited = new Uint8Array(W * H);
  const components = [];
  const queue = [];

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const start = y * W + x;
      if (visited[start] || data[start * 4 + 3] < alphaThreshold) continue;
      visited[start] = 1;
      queue.length = 0;
      queue.push(start);
      let head = 0;
      let minX = x, maxX = x, minY = y, maxY = y;
      let sumX = 0, sumY = 0;
      const pixels = [];

      while (head < queue.length) {
        const p = queue[head++];
        const px = p % W;
        const py = (p - px) / W;
        pixels.push(p);
        sumX += px;
        sumY += py;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = py + dy;
          if (ny < 0 || ny >= H) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = px + dx;
            if (nx < 0 || nx >= W) continue;
            const np = ny * W + nx;
            if (!visited[np] && data[np * 4 + 3] >= alphaThreshold) {
              visited[np] = 1;
              queue.push(np);
            }
          }
        }
      }

      const count = pixels.length;
      components.push({
        count,
        minX,
        minY,
        maxX,
        maxY,
        cx: sumX / count,
        cy: sumY / count,
        pixels,
      });
    }
  }

  components.sort((a, b) => b.count - a.count);
  return components;
}

/**
 * Zero RGBA of connected components smaller than minPixels, returning a cleaned copy.
 */
export function removeSmallIslands(png, minPixels = 10, alphaThreshold = 20) {
  const out = new PNG({ width: png.width, height: png.height });
  png.data.copy(out.data);
  const comps = findConnectedComponents(out, alphaThreshold);
  for (const c of comps) {
    if (c.count >= minPixels) continue;
    for (const p of c.pixels) {
      const i = p * 4;
      out.data[i] = 0;
      out.data[i + 1] = 0;
      out.data[i + 2] = 0;
      out.data[i + 3] = 0;
    }
  }
  return out;
}

/**
 * Keep only the top maxKeep largest connected components, zeroing all others.
 */
export function keepLargestComponents(png, maxKeep = 1, alphaThreshold = 20) {
  const out = new PNG({ width: png.width, height: png.height });
  png.data.copy(out.data);
  const comps = findConnectedComponents(out, alphaThreshold);
  for (let idx = maxKeep; idx < comps.length; idx++) {
    for (const p of comps[idx].pixels) {
      const i = p * 4;
      out.data[i] = 0;
      out.data[i + 1] = 0;
      out.data[i + 2] = 0;
      out.data[i + 3] = 0;
    }
  }
  return out;
}

/**
 * Build a smooth off-white sclera ellipse centered at (cx, cy) clipped strictly
 * below the upper-lash minimum Y per column so sclera never peeks above lashes.
 */
export function buildScleraInsideLashes(upperLashPng, cx, cy, rx, ry) {
  const { width: W, height: H, data } = upperLashPng;
  const out = createEmpty(W, H);
  const colMinY = new Int32Array(W).fill(H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      if (data[(y * W + x) * 4 + 3] >= 40) {
        colMinY[x] = y;
        break;
      }
    }
  }

  const x0 = Math.max(0, Math.floor(cx - rx - 1));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + 1));
  const y0 = Math.max(0, Math.floor(cy - ry - 1));
  const y1 = Math.min(H - 1, Math.ceil(cy + ry + 1));

  for (let x = x0; x <= x1; x++) {
    // Require upper lash coverage (or immediate neighbor) so sclera doesn't float outside lid.
    let lashTop = colMinY[x];
    if (lashTop >= H) {
      const l = x > 0 ? colMinY[x - 1] : H;
      const r = x + 1 < W ? colMinY[x + 1] : H;
      lashTop = Math.min(l, r);
    }
    const minAllowedY = lashTop < H ? lashTop + 1 : Math.ceil(cy);
    for (let y = Math.max(y0, minAllowedY); y <= y1; y++) {
      const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
      if (d > 1.0) continue;
      const shade = clamp((cy - 2 - y) / Math.max(4, ry * 0.7), 0, 1);
      const i = (y * W + x) * 4;
      out.data[i] = Math.round(251 - shade * 30);
      out.data[i + 1] = Math.round(248 - shade * 28);
      out.data[i + 2] = Math.round(250 - shade * 20);
      out.data[i + 3] = Math.round(255 * clamp((1.0 - d) / 0.1, 0, 1));
    }
  }
  return out;
}

function smoothSeries(arr, x0, x1, radius = 2, passes = 2) {
  const len = arr.length;
  // Fill small interior NaN gaps by linear interpolation
  let last = -1;
  for (let x = x0; x <= x1; x++) {
    if (Number.isFinite(arr[x])) {
      if (last >= 0 && x - last > 1) {
        for (let k = last + 1; k < x; k++) {
          const t = (k - last) / (x - last);
          arr[k] = arr[last] * (1 - t) + arr[x] * t;
        }
      }
      last = x;
    }
  }
  const tmp = new Float32Array(len);
  for (let p = 0; p < passes; p++) {
    tmp.set(arr);
    for (let x = x0; x <= x1; x++) {
      if (!Number.isFinite(arr[x])) continue;
      let sum = 0, cnt = 0;
      for (let dx = -radius; dx <= radius; dx++) {
        const nx = x + dx;
        if (nx >= x0 && nx <= x1 && Number.isFinite(arr[nx])) {
          sum += arr[nx];
          cnt++;
        }
      }
      if (cnt) tmp[x] = sum / cnt;
    }
    arr.set(tmp);
  }
}

/**
 * Contour-based eye stack extractor from master + faceBase.
 * Traces the curved upper lash arch (never baking iris into lashes_upper),
 * builds an aperture-matched almond sclera, separates clean iris + pupil +
 * highlights centered in the sclera, and masks hair out of brow/crease/lower lashes.
 */
export function extractEyePartsFromMaster({
  master,
  faceBase,
  hairBangs = null,
  hairSides = null,
  eyesClosedSrc = null,
  xMin,
  xMax,
  yMin,
  yMax,
  browYMax,
  creaseYMax,
  isLeft,
  irisCenterOffsetX = 0,
  maxLashThickness = 9,
}) {
  const W = master.width;
  const H = master.height;
  const eyeScale = Math.max(1, (xMax - xMin) / 72);
  const effMaxLash = Math.round(maxLashThickness * eyeScale);
  const px = (x, y) => (y * W + x) * 4;
  const isHair = (x, y) => {
    const i = px(x, y);
    return (
      (hairBangs && hairBangs.data[i + 3] > 30) ||
      (hairSides && hairSides.data[i + 3] > 30)
    );
  };

  const scleraPng = createEmpty(W, H);
  const irisPng = createEmpty(W, H);
  const pupilPng = createEmpty(W, H);
  const hlMainPng = createEmpty(W, H);
  const hlSubPng = createEmpty(W, H);
  let lashesUpperPng = createEmpty(W, H);
  let lashesLowerPng = createEmpty(W, H);
  let creasePng = createEmpty(W, H);
  let browPng = createEmpty(W, H);
  const starryPng = createEmpty(W, H);

  // 1. Trace upper lash arch column-by-column
  const lashTopY = new Float32Array(W).fill(NaN);
  const lashBotY = new Float32Array(W).fill(NaN);
  let lashX0 = W, lashX1 = -1;
  for (let x = xMin; x <= xMax; x++) {
    let top = -1, bot = -1;
    for (let y = creaseYMax + 1; y <= yMax; y++) {
      const i = px(x, y);
      if (master.data[i + 3] < 140) continue;
      const r = master.data[i], g = master.data[i + 1], b = master.data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const isDarkLash = lum < 72 && (r - b) < 28;
      if (top < 0) {
        if (isDarkLash) {
          top = y;
          bot = y;
        }
      } else if (isDarkLash && y - top <= effMaxLash) {
        bot = y;
      } else if (y - bot >= Math.max(2, Math.round(2 * eyeScale))) {
        break;
      }
    }
    if (top >= 0) {
      lashTopY[x] = top;
      lashBotY[x] = bot;
      if (x < lashX0) lashX0 = x;
      if (x > lashX1) lashX1 = x;
    }
  }
  if (lashX1 >= lashX0) {
    const rLash = Math.max(2, Math.round(2 * eyeScale));
    smoothSeries(lashTopY, lashX0, lashX1, rLash, 2);
    smoothSeries(lashBotY, lashX0, lashX1, rLash, 2);
  }

  const lashPadTop = Math.max(2, Math.round(3 * eyeScale));
  for (let x = lashX0; x <= lashX1; x++) {
    if (!Number.isFinite(lashTopY[x]) || !Number.isFinite(lashBotY[x])) continue;
    const y0 = Math.max(yMin, Math.floor(lashTopY[x]) - lashPadTop);
    const y1 = Math.min(yMax, Math.ceil(lashBotY[x]));
    for (let y = y0; y <= y1; y++) {
      const i = px(x, y);
      if (master.data[i + 3] < 120) continue;
      const r = master.data[i], g = master.data[i + 1], b = master.data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < 155) {
        const softA = Math.round(255 * clamp((155 - lum) / 70, 0, 1));
        lashesUpperPng.data[i] = r;
        lashesUpperPng.data[i + 1] = g;
        lashesUpperPng.data[i + 2] = b;
        lashesUpperPng.data[i + 3] = softA;
      }
    }
  }
  lashesUpperPng = keepLargestComponents(lashesUpperPng, 1, 20);

  // 2. Trace true eye-aperture sclera contour below lashBotY
  const openTopY = new Float32Array(W).fill(NaN);
  const openBotY = new Float32Array(W).fill(NaN);
  let sclX0 = W, sclX1 = -1;
  let sclR = 0, sclG = 0, sclB = 0, sclN = 0;
  const maxOpenH = Math.round(36 * eyeScale);
  const minOpenH = Math.max(3, Math.round(3 * eyeScale));

  for (let x = lashX0 + Math.round(2 * eyeScale); x <= lashX1 - Math.round(2 * eyeScale); x++) {
    if (!Number.isFinite(lashBotY[x])) continue;
    const startY = Math.ceil(lashBotY[x]);
    let bot = -1;
    let skinRun = 0;
    for (let y = startY; y <= Math.min(yMax, startY + maxOpenH); y++) {
      const i = px(x, y);
      if (master.data[i + 3] < 140) continue;
      const r = master.data[i], g = master.data[i + 1], b = master.data[i + 2];
      const fr = faceBase.data[i], fg = faceBase.data[i + 1], fb = faceBase.data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const diff = Math.abs(r - fr) + Math.abs(g - fg) + Math.abs(b - fb);
      const isWhiteSclera = lum > 158 && sat < 40 && (b >= fb - 8 || lum > 195);
      const isDarkIris = lum < 162 && diff > 42;
      if (isWhiteSclera) {
        sclR += r; sclG += g; sclB += b; sclN++;
        bot = y;
        skinRun = 0;
      } else if (isDarkIris) {
        bot = y;
        skinRun = 0;
      } else {
        skinRun++;
        if (skinRun >= Math.max(2, Math.round(2 * eyeScale)) && bot >= 0) break;
      }
    }
    if (bot >= startY + minOpenH) {
      openTopY[x] = Math.max(lashTopY[x] + 1, lashBotY[x] - 1);
      openBotY[x] = bot;
      if (x < sclX0) sclX0 = x;
      if (x > sclX1) sclX1 = x;
    }
  }
  if (sclX1 >= sclX0) {
    smoothSeries(openTopY, sclX0, sclX1, Math.max(3, Math.round(3 * eyeScale)), 2);
    smoothSeries(openBotY, sclX0, sclX1, Math.max(5, Math.round(5 * eyeScale)), 3);
  }

  const baseSclR = sclN ? Math.round(sclR / sclN) : 246;
  const baseSclG = sclN ? Math.round(sclG / sclN) : 242;
  const baseSclB = sclN ? Math.round(sclB / sclN) : 238;
  let sclSumX = 0, sclSumY = 0, sclCnt = 0;
  for (let x = sclX0; x <= sclX1; x++) {
    if (!Number.isFinite(openTopY[x]) || !Number.isFinite(openBotY[x])) continue;
    const tY = openTopY[x], bY = openBotY[x];
    const hCol = Math.max(2, bY - tY);
    const xEdge = Math.min(x - sclX0 + 1, sclX1 - x + 1);
    const xAlpha = clamp(xEdge / 2.2, 0, 1);
    for (let y = Math.floor(tY); y <= Math.ceil(bY); y++) {
      const topA = clamp(y - tY + 1, 0, 1);
      const botA = clamp(bY - y + 1, 0, 1);
      const a = Math.round(255 * Math.min(xAlpha, topA, botA));
      if (a <= 0) continue;
      const frac = clamp((y - tY) / hCol, 0, 1);
      const shadow = clamp(1 - frac / 0.35, 0, 1) * 0.14;
      const i = px(x, y);
      scleraPng.data[i] = Math.round(baseSclR * (1 - shadow));
      scleraPng.data[i + 1] = Math.round(baseSclG * (1 - shadow * 1.05));
      scleraPng.data[i + 2] = Math.round(baseSclB * (1 - shadow * 0.9));
      scleraPng.data[i + 3] = a;
      sclSumX += x; sclSumY += y; sclCnt++;
    }
  }
  const eyeCx = sclCnt ? sclSumX / sclCnt : (xMin + xMax) * 0.5;
  const eyeCy = sclCnt ? sclSumY / sclCnt : (yMin + yMax) * 0.5;

  // 3. Sample 4 real iris/pupil color stops from largest dark connected component inside aperture
  const irisMaskPng = createEmpty(W, H);
  for (let x = sclX0 + 3; x <= sclX1 - 3; x++) {
    if (!Number.isFinite(openTopY[x]) || !Number.isFinite(openBotY[x])) continue;
    for (let y = Math.ceil(openTopY[x]) + 1; y <= Math.floor(openBotY[x]) - 1; y++) {
      const i = px(x, y);
      const r = master.data[i], g = master.data[i + 1], b = master.data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum < 142 && !(lum > 165 && sat < 35)) {
        irisMaskPng.data[i + 3] = 255;
      }
    }
  }
  const irisComps = findConnectedComponents(irisMaskPng, 128);
  const topIris = irisComps[0];
  const samples = [];
  if (topIris) {
    for (const p of topIris.pixels) {
      const i = p * 4;
      const r = master.data[i], g = master.data[i + 1], b = master.data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < 165) samples.push({ r, g, b, lum });
    }
  }
  samples.sort((a, b) => a.lum - b.lum);
  const bandMean = (lo, hi, fallback) => {
    if (!samples.length) return fallback;
    const i0 = Math.floor(samples.length * lo);
    const i1 = Math.max(i0 + 1, Math.floor(samples.length * hi));
    let sr = 0, sg = 0, sb = 0, n = 0;
    for (let k = i0; k < i1 && k < samples.length; k++) {
      sr += samples[k].r; sg += samples[k].g; sb += samples[k].b; n++;
    }
    return n ? [Math.round(sr / n), Math.round(sg / n), Math.round(sb / n)] : fallback;
  };
  const pupilRGB = bandMean(0.0, 0.12, [38, 22, 18]);
  const ringRGB = bandMean(0.12, 0.28, [68, 42, 32]);
  const midRGB = bandMean(0.35, 0.65, [104, 68, 52]);
  const glowRGB = bandMean(0.72, 0.92, [132, 90, 68]);

  const irx = clamp(Math.max(13.5 * eyeScale, Math.min(16.0 * eyeScale, (sclX1 - sclX0 + 1) * 0.30)), 12.5 * eyeScale, 17.5 * eyeScale);
  const iry = irx * 0.94;
  const dstIrisCx = eyeCx + irisCenterOffsetX;
  const dstIrisCy = eyeCy + 0.5 * eyeScale;
  const srcIrisCx = topIris ? topIris.cx : eyeCx;
  const srcIrisCy = topIris ? topIris.cy : eyeCy;
  const lerp3 = (a, b, t) => [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];

  // 4. Preserve real painted iris texture centered on dstIrisCx/Cy, with clean pupil + highlights
  for (let y = Math.floor(dstIrisCy - iry - 2); y <= Math.ceil(dstIrisCy + iry + 2); y++) {
    for (let x = Math.floor(dstIrisCx - irx - 2); x <= Math.ceil(dstIrisCx + irx + 2); x++) {
      const d = Math.hypot((x - dstIrisCx) / irx, (y - dstIrisCy) / iry);
      if (d > 1.0) continue;
      const edgeA = Math.round(255 * clamp((1.0 - d) / (1.4 * eyeScale / irx), 0, 1));
      const tVert = clamp((y - (dstIrisCy - iry)) / (2 * iry), 0, 1);
      let fallbackRgb = tVert < 0.38
        ? lerp3(ringRGB, midRGB, smoothstep(0.05, 0.38, tVert))
        : lerp3(midRGB, glowRGB, smoothstep(0.50, 0.88, tVert) * (1 - smoothstep(0.68, 0.92, d)));
      if (d > 0.80) {
        const ringW = smoothstep(0.80, 0.97, d);
        fallbackRgb = lerp3(fallbackRgb, [Math.round(ringRGB[0] * 0.82), Math.round(ringRGB[1] * 0.82), Math.round(ringRGB[2] * 0.82)], ringW);
      }
      const sx = Math.round(srcIrisCx + (x - dstIrisCx));
      const sy = Math.round(srcIrisCy + (y - dstIrisCy));
      let rgb = fallbackRgb;
      if (sx >= 0 && sx < W && sy >= 0 && sy < H) {
        const si = px(sx, sy);
        const r = master.data[si], g = master.data[si + 1], b = master.data[si + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        const belowLash = Number.isFinite(lashBotY[sx]) ? sy >= lashBotY[sx] + Math.round(eyeScale) : true;
        const aboveBot = Number.isFinite(openBotY[sx]) ? sy <= openBotY[sx] - Math.round(eyeScale) : true;
        const isHL = belowLash && lum > 178 && d < 0.80;
        const isWhiteSclera = lum > 172 && sat < 32;
        const isSkin = lum > 155 && (r - g) > 22;
        if (isHL) {
          if (y < dstIrisCy + eyeScale) {
            hlMainPng.data[px(x, y)] = 255; hlMainPng.data[px(x, y) + 1] = 252; hlMainPng.data[px(x, y) + 2] = 248;
            hlMainPng.data[px(x, y) + 3] = edgeA;
          } else {
            hlSubPng.data[px(x, y)] = 255; hlSubPng.data[px(x, y) + 1] = 245; hlSubPng.data[px(x, y) + 2] = 236;
            hlSubPng.data[px(x, y) + 3] = Math.round(edgeA * 0.85);
          }
        } else if (belowLash && aboveBot && !isWhiteSclera && !isSkin && lum < 168 && d > 0.42 && d < 0.86) {
          const blend = smoothstep(0.42, 0.56, d) * (1 - smoothstep(0.76, 0.86, d)) * 0.65;
          rgb = lerp3(fallbackRgb, [r, g, b], blend);
        }
      }
      const di = px(x, y);
      irisPng.data[di] = rgb[0];
      irisPng.data[di + 1] = rgb[1];
      irisPng.data[di + 2] = rgb[2];
      irisPng.data[di + 3] = edgeA;
    }
  }

  const prx = irx * 0.40;
  const pry = iry * 0.42;
  const pyCenter = dstIrisCy - 0.5 * eyeScale;
  for (let y = Math.floor(pyCenter - pry - 2); y <= Math.ceil(pyCenter + pry + 2); y++) {
    for (let x = Math.floor(dstIrisCx - prx - 2); x <= Math.ceil(dstIrisCx + prx + 2); x++) {
      const d = Math.hypot((x - dstIrisCx) / prx, (y - pyCenter) / pry);
      if (d > 1.0) continue;
      const di = px(x, y);
      pupilPng.data[di] = pupilRGB[0];
      pupilPng.data[di + 1] = pupilRGB[1];
      pupilPng.data[di + 2] = pupilRGB[2];
      pupilPng.data[di + 3] = Math.round(255 * clamp((1.0 - d) / 0.22, 0, 1));
    }
  }

  if (!alphaBounds(hlMainPng, 4)) {
    const hlMx = dstIrisCx - irx * 0.32;
    const hlMy = dstIrisCy - iry * 0.24;
    const hrX = 2.8 * eyeScale, hrY = 2.4 * eyeScale;
    for (let y = Math.floor(hlMy - hrY - 2); y <= Math.ceil(hlMy + hrY + 2); y++) {
      for (let x = Math.floor(hlMx - hrX - 2); x <= Math.ceil(hlMx + hrX + 2); x++) {
        const d = Math.hypot((x - hlMx) / hrX, (y - hlMy) / hrY);
        if (d > 1.0) continue;
        const di = px(x, y);
        hlMainPng.data[di] = 255; hlMainPng.data[di + 1] = 252; hlMainPng.data[di + 2] = 248;
        hlMainPng.data[di + 3] = Math.round(245 * clamp((1.0 - d) / 0.35, 0, 1));
      }
    }
  }
  if (!alphaBounds(hlSubPng, 4)) {
    const hlSx = dstIrisCx + irx * 0.30;
    const hlSy = dstIrisCy + iry * 0.34;
    const hrX = 2.2 * eyeScale, hrY = 1.8 * eyeScale;
    for (let y = Math.floor(hlSy - hrY - 2); y <= Math.ceil(hlSy + hrY + 2); y++) {
      for (let x = Math.floor(hlSx - hrX - 2); x <= Math.ceil(hlSx + hrX + 2); x++) {
        const d = Math.hypot((x - hlSx) / hrX, (y - hlSy) / hrY);
        if (d > 1.0) continue;
        const di = px(x, y);
        hlSubPng.data[di] = 255; hlSubPng.data[di + 1] = 245; hlSubPng.data[di + 2] = 236;
        hlSubPng.data[di + 3] = Math.round(155 * clamp((1.0 - d) / 0.45, 0, 1));
      }
    }
  }

  // 5. Hair-masked brow, crease, and tight lower lashes
  for (let y = yMin; y <= browYMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      if (isHair(x, y)) continue;
      const i = px(x, y);
      if (master.data[i + 3] < 160) continue;
      const r = master.data[i], g = master.data[i + 1], b = master.data[i + 2];
      const diff = Math.abs(r - faceBase.data[i]) + Math.abs(g - faceBase.data[i + 1]) + Math.abs(b - faceBase.data[i + 2]);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < 155 && diff > 45) {
        browPng.data[i] = r; browPng.data[i + 1] = g; browPng.data[i + 2] = b;
        browPng.data[i + 3] = clamp(Math.round(diff * 3.2), 0, 255);
      }
    }
  }
  for (let x = Math.max(xMin, lashX0); x <= Math.min(xMax, lashX1); x++) {
    if (!Number.isFinite(lashTopY[x])) continue;
    const cy0 = Math.max(browYMax + 1, Math.floor(lashTopY[x]) - 9);
    const cy1 = Math.max(cy0, Math.floor(lashTopY[x]) - 2);
    for (let y = cy0; y <= cy1; y++) {
      if (isHair(x, y)) continue;
      const i = px(x, y);
      if (master.data[i + 3] < 160) continue;
      const r = master.data[i], g = master.data[i + 1], b = master.data[i + 2];
      const diff = Math.abs(r - faceBase.data[i]) + Math.abs(g - faceBase.data[i + 1]) + Math.abs(b - faceBase.data[i + 2]);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < 195 && lum > 70 && diff > 28) {
        creasePng.data[i] = r; creasePng.data[i + 1] = g; creasePng.data[i + 2] = b;
        creasePng.data[i + 3] = clamp(Math.round(diff * 2.8), 0, 255);
      }
    }
  }
  for (let x = Math.max(xMin, sclX0 - 3); x <= Math.min(xMax, sclX1 + 3); x++) {
    const cx = clamp(x, sclX0, sclX1);
    if (!Number.isFinite(openBotY[cx])) continue;
    const ly0 = Math.floor(openBotY[cx]) - 1;
    const ly1 = Math.min(yMax, Math.ceil(openBotY[cx]) + 10);
    for (let y = ly0; y <= ly1; y++) {
      if (isHair(x, y)) continue;
      const i = px(x, y);
      if (master.data[i + 3] < 160 || lashesUpperPng.data[i + 3] > 0) continue;
      const r = master.data[i], g = master.data[i + 1], b = master.data[i + 2];
      const diff = Math.abs(r - faceBase.data[i]) + Math.abs(g - faceBase.data[i + 1]) + Math.abs(b - faceBase.data[i + 2]);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum > 180 && r - g < 26) continue;
      if (diff < 28) continue;
      lashesLowerPng.data[i] = r; lashesLowerPng.data[i + 1] = g; lashesLowerPng.data[i + 2] = b;
      lashesLowerPng.data[i + 3] = clamp(Math.round(diff * 2.8), 0, 255);
    }
  }
  if (alphaBounds(browPng, 4)) browPng = keepLargestComponents(browPng, 1, 20);
  else {
    for (let x = Math.round(eyeCx - 14); x <= Math.round(eyeCx + 14); x++) {
      const t = (x - eyeCx) / 14;
      const y = Math.round(browYMax - 4 + t * t * 3);
      const i = px(x, y);
      browPng.data[i] = 128; browPng.data[i + 1] = 96; browPng.data[i + 2] = 80;
      browPng.data[i + 3] = Math.round(180 * (1 - t * t * 0.7));
    }
  }
  if (alphaBounds(creasePng, 4)) creasePng = keepLargestComponents(creasePng, 1, 20);
  else {
    for (let x = Math.round(eyeCx - 18); x <= Math.round(eyeCx + 18); x++) {
      const t = (x - eyeCx) / 18;
      const y = Math.round(eyeCy - 17 + t * t * 5);
      const i = px(x, y);
      creasePng.data[i] = 135; creasePng.data[i + 1] = 95; creasePng.data[i + 2] = 82;
      creasePng.data[i + 3] = Math.round(140 * (1 - t * t));
    }
  }
  lashesLowerPng = removeSmallIslands(lashesLowerPng, 3, 18);

  // Starry sparkle overlay
  for (let y = Math.round(dstIrisCy - 10); y <= Math.round(dstIrisCy + 10); y++) {
    for (let x = Math.round(dstIrisCx - 10); x <= Math.round(dstIrisCx + 10); x++) {
      const star = Math.pow(Math.abs(x - dstIrisCx) / 8.0, 0.55) + Math.pow(Math.abs(y - dstIrisCy) / 8.0, 0.55);
      if (star > 1) continue;
      const i = px(x, y);
      starryPng.data[i] = 255; starryPng.data[i + 1] = 248; starryPng.data[i + 2] = 225;
      starryPng.data[i + 3] = Math.round(clamp((1 - star) * 2.4, 0, 1) * 240);
    }
  }

  // 6. Aligned closed eye arc matching sclera width & center
  const sclW = Math.max(30, sclX1 - sclX0 + 1);
  const closedPng = createEmpty(W, H);
  const srcClosedBox = eyesClosedSrc ? alphaBounds(eyesClosedSrc, 10) : null;
  if (eyesClosedSrc && srcClosedBox) {
    const dstW = Math.round(sclW + 4);
    const dstH = 14;
    const dx0 = Math.round(eyeCx - dstW * 0.5);
    const dy0 = Math.round(eyeCy - 5);
    const sw = srcClosedBox.maxX - srcClosedBox.minX + 1;
    const sh = srcClosedBox.maxY - srcClosedBox.minY + 1;
    for (let dy = 0; dy < dstH; dy++) {
      const sy = srcClosedBox.minY + (dy / Math.max(1, dstH - 1)) * (sh - 1);
      const y0 = Math.floor(sy), y1 = Math.min(H - 1, y0 + 1), fy = sy - y0;
      for (let dx = 0; dx < dstW; dx++) {
        const sx = srcClosedBox.minX + (dx / Math.max(1, dstW - 1)) * (sw - 1);
        const x0 = Math.floor(sx), x1 = Math.min(W - 1, x0 + 1), fx = sx - x0;
        const di = px(clamp(dx0 + dx, 0, W - 1), clamp(dy0 + dy, 0, H - 1));
        const i00 = px(x0, y0), i10 = px(x1, y0), i01 = px(x0, y1), i11 = px(x1, y1);
        for (let k = 0; k < 4; k++) {
          const v0 = eyesClosedSrc.data[i00 + k] * (1 - fx) + eyesClosedSrc.data[i10 + k] * fx;
          const v1 = eyesClosedSrc.data[i01 + k] * (1 - fx) + eyesClosedSrc.data[i11 + k] * fx;
          closedPng.data[di + k] = Math.round(v0 * (1 - fy) + v1 * fy);
        }
      }
    }
  } else {
    const halfW = sclW * 0.52;
    for (let x = Math.round(eyeCx - halfW); x <= Math.round(eyeCx + halfW); x++) {
      const t = (x - eyeCx) / halfW;
      const cy = eyeCy + 2 - (1 - t * t) * 4.5;
      for (let dy = -2; dy <= 2; dy++) {
        const y = Math.round(cy + dy);
        const a = Math.round(255 * clamp(1 - Math.abs(dy) / 2.2, 0, 1) * clamp(1 - Math.abs(t) * 0.3, 0, 1));
        const i = px(x, y);
        closedPng.data[i] = 48; closedPng.data[i + 1] = 28; closedPng.data[i + 2] = 22;
        closedPng.data[i + 3] = Math.max(closedPng.data[i + 3], a);
      }
    }
  }

  return {
    scleraPng,
    irisPng,
    pupilPng,
    hlMainPng,
    hlSubPng,
    lashesUpperPng,
    lashesLowerPng,
    creasePng,
    closedPng,
    starryPng,
    browPng,
    center: [Number(eyeCx.toFixed(2)), Number(eyeCy.toFixed(2))],
    irisCenter: [Number(dstIrisCx.toFixed(2)), Number(dstIrisCy.toFixed(2))],
    scleraSize: [sclW, Math.max(12, Math.round(openBotY[Math.round(eyeCx)] - openTopY[Math.round(eyeCx)] + 1) || 22)],
    irisSize: [Math.round(irx * 2), Math.round(iry * 2)],
  };
}

/**
 * Compute render.eyeGaze travel values in pack pixels, compensating for
 * webglRenderer.ts eyeGazeScaleX/Y so iris and pupil sweep cleanly across the sclera.
 */
export function computeEyeGazeConfig(scleraW, scleraH, irisW, irisH, hasPupil = true) {
  const scaleX = clamp((scleraW + 8) / 64, 0.48, 1.0);
  const scaleY = clamp((scleraH + 8) / 48, 0.45, 1.0);
  const targetIrisX = clamp((scleraW - irisW) * 0.55 + 2.5, 9.5, 18.0);
  const targetIrisUpY = clamp(scleraH * 0.24, 4.5, 9.0);
  const targetIrisDownY = clamp(scleraH * 0.28, 5.5, 10.5);
  const r1 = (v) => Number(v.toFixed(1));
  const irisX = r1(targetIrisX / scaleX);
  const irisUpY = r1(targetIrisUpY / scaleY);
  const irisDownY = r1(targetIrisDownY / scaleY);
  const pMul = hasPupil ? 1.18 : 1.0;
  return {
    irisX,
    irisUpY,
    irisDownY,
    pupilX: r1(irisX * pMul),
    pupilUpY: r1(irisUpY * pMul),
    pupilDownY: r1(irisDownY * pMul),
    highlightMainX: r1(irisX * 1.08),
    highlightMainY: r1(irisDownY * 1.04),
    highlightSubX: r1(irisX * 0.88),
    highlightSubY: r1(irisDownY * 0.86),
  };
}

/**
 * Split 5 AI-generated per-layer eye sheets (p4_eyes.txt workflow: sclera, iris,
 * highlights, lashesUpper, lashesLower) cleanly into R (x < splitX) and L (x >= splitX)
 * without any pixel-threshold carving or synthetic iris repainting.
 */
export function splitAiEyeLayers({
  sclera,
  iris,
  highlights,
  lashesUpper,
  lashesLower,
  closed = null,
  brow = null,
  splitX,
}) {
  const W = sclera.width;
  const H = sclera.height;
  const fallbackSx = Math.round(splitX ?? W * 0.5);
  const layers = new Map();
  for (const layer of [sclera, iris, highlights, lashesUpper, lashesLower, closed, brow]) {
    if (layer && !layers.has(layer)) layers.set(layer, removeGeminiWatermark(layer));
  }

  const findEyeMidlineX = (png) => {
    if (!png) return fallbackSx;
    const colSum = new Float64Array(W);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const a = png.data[(y * W + x) * 4 + 3];
        if (a >= 16) colSum[x] += a;
      }
    }
    let peakL = 0, peakLx = Math.round(W * 0.30);
    let peakR = 0, peakRx = Math.round(W * 0.70);
    for (let x = Math.round(W * 0.12); x < Math.round(W * 0.48); x++) {
      if (colSum[x] > peakL) { peakL = colSum[x]; peakLx = x; }
    }
    for (let x = Math.round(W * 0.52); x < Math.round(W * 0.88); x++) {
      if (colSum[x] > peakR) { peakR = colSum[x]; peakRx = x; }
    }
    if (peakL <= 0 || peakR <= 0 || peakRx - peakLx < W * 0.12) return fallbackSx;
    let bestVal = Infinity, bestX = Math.round((peakLx + peakRx) * 0.5);
    const xStart = Math.max(Math.round(W * 0.30), peakLx + Math.round((peakRx - peakLx) * 0.25));
    const xEnd = Math.min(Math.round(W * 0.70), peakRx - Math.round((peakRx - peakLx) * 0.25));
    for (let x = xStart; x <= xEnd; x++) {
      if (colSum[x] < bestVal) { bestVal = colSum[x]; bestX = x; }
    }
    return bestX;
  };

  const sideMask = (layer, isLeft, minIsland = 8) => {
    const out = createEmpty(W, H);
    const src = layers.get(layer);
    if (!src) return out;
    const sx = findEyeMidlineX(src);
    for (let y = 0; y < H; y++) {
      for (let x = isLeft ? sx : 0; x < (isLeft ? W : sx); x++) {
        const i = (y * W + x) * 4;
        if (src.data[i + 3] < 12) continue;
        out.data[i] = src.data[i];
        out.data[i + 1] = src.data[i + 1];
        out.data[i + 2] = src.data[i + 2];
        out.data[i + 3] = src.data[i + 3];
      }
    }
    return minIsland > 0 ? removeSmallIslands(out, minIsland, 16) : out;
  };

  const buildSide = (isLeft) => {
    const scleraPng = keepLargestComponents(sideMask(sclera, isLeft, 12), 1, 20);
    const irisPng = keepLargestComponents(sideMask(iris, isLeft, 12), 1, 20);
    const lashesUpperPng = sideMask(lashesUpper, isLeft, 6);
    const lashesLowerPng = sideMask(lashesLower, isLeft, 4);
    const hlAll = sideMask(highlights, isLeft, 2);
    const browPng = brow ? sideMask(brow, isLeft, 6) : createEmpty(W, H);

    const sb = alphaBounds(scleraPng, 20) ?? { minX: 0, maxX: 10, minY: 0, maxY: 10 };
    const ib = alphaBounds(irisPng, 20) ?? sb;
    const eyeCx = (sb.minX + sb.maxX) * 0.5;
    const eyeCy = (sb.minY + sb.maxY) * 0.5;
    const irisCx = (ib.minX + ib.maxX) * 0.5;
    const irisCy = (ib.minY + ib.maxY) * 0.5;
    const sclW = sb.maxX - sb.minX + 1;
    const sclH = sb.maxY - sb.minY + 1;
    const irisW = ib.maxX - ib.minX + 1;
    const irisH = ib.maxY - ib.minY + 1;

    const hlMainPng = createEmpty(W, H);
    const hlSubPng = createEmpty(W, H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        if (hlAll.data[i + 3] === 0) continue;
        const dst = y <= eyeCy + sclH * 0.12 ? hlMainPng : hlSubPng;
        dst.data[i] = hlAll.data[i];
        dst.data[i + 1] = hlAll.data[i + 1];
        dst.data[i + 2] = hlAll.data[i + 2];
        dst.data[i + 3] = hlAll.data[i + 3];
      }
    }
    if (!alphaBounds(hlSubPng, 4)) {
      const rx = Math.max(2, irisW * 0.06), ry = Math.max(2, irisH * 0.05);
      const hx = irisCx + irisW * 0.16, hy = irisCy + irisH * 0.22;
      for (let y = Math.floor(hy - ry - 1); y <= Math.ceil(hy + ry + 1); y++) {
        for (let x = Math.floor(hx - rx - 1); x <= Math.ceil(hx + rx + 1); x++) {
          const d = Math.hypot((x - hx) / rx, (y - hy) / ry);
          if (d > 1) continue;
          const i = (clamp(y, 0, H - 1) * W + clamp(x, 0, W - 1)) * 4;
          hlSubPng.data[i] = 255; hlSubPng.data[i + 1] = 250; hlSubPng.data[i + 2] = 248;
          hlSubPng.data[i + 3] = Math.round(90 * (1 - d));
        }
      }
    }

    const starryPng = createEmpty(W, H);
    const sr = Math.max(8, irisW * 0.28);
    for (let y = Math.floor(irisCy - sr); y <= Math.ceil(irisCy + sr); y++) {
      for (let x = Math.floor(irisCx - sr); x <= Math.ceil(irisCx + sr); x++) {
        const star = Math.pow(Math.abs(x - irisCx) / sr, 0.55) + Math.pow(Math.abs(y - irisCy) / sr, 0.55);
        if (star > 1) continue;
        const i = (clamp(y, 0, H - 1) * W + clamp(x, 0, W - 1)) * 4;
        starryPng.data[i] = 255; starryPng.data[i + 1] = 248; starryPng.data[i + 2] = 230;
        starryPng.data[i + 3] = Math.round(clamp((1 - star) * 2.2, 0, 1) * 235);
      }
    }

    let closedPng = closed ? sideMask(closed, isLeft, 6) : createEmpty(W, H);
    if (!alphaBounds(closedPng, 4)) {
      let lr = 36, lg = 30, lb = 32, lcnt = 0;
      const ub = alphaBounds(lashesUpperPng, 4);
      if (ub) {
        let sr = 0, sg = 0, sbSum = 0;
        for (let y = ub.minY; y <= ub.maxY; y += 2) {
          for (let x = ub.minX; x <= ub.maxX; x += 2) {
            const i = (y * W + x) * 4;
            if (lashesUpperPng.data[i + 3] < 200) continue;
            const lum = 0.299 * lashesUpperPng.data[i] + 0.587 * lashesUpperPng.data[i + 1] + 0.114 * lashesUpperPng.data[i + 2];
            if (lum < 75) {
              sr += lashesUpperPng.data[i]; sg += lashesUpperPng.data[i + 1]; sbSum += lashesUpperPng.data[i + 2];
              lcnt++;
            }
          }
        }
        if (lcnt > 0) { lr = Math.round(sr / lcnt); lg = Math.round(sg / lcnt); lb = Math.round(sbSum / lcnt); }
      }
      const sideDir = isLeft ? 1 : -1;
      const halfW = sclW * 0.54;
      const archY = (t) => eyeCy + sclH * 0.14 - (1 - t * t) * (sclH * 0.15);
      const stamp = (px, py, rad, aMul = 1) => {
        const rCeil = Math.ceil(rad + 1);
        for (let dy = -rCeil; dy <= rCeil; dy++) {
          const y = Math.round(py + dy);
          if (y < 0 || y >= H) continue;
          for (let dx = -rCeil; dx <= rCeil; dx++) {
            const x = Math.round(px + dx);
            if (x < 0 || x >= W) continue;
            const d = Math.hypot(x - px, y - py);
            if (d > rad + 1) continue;
            const a = Math.round(255 * clamp(1 - Math.max(0, d - rad), 0, 1) * aMul);
            const i = (y * W + x) * 4;
            if (a > closedPng.data[i + 3]) {
              closedPng.data[i] = lr; closedPng.data[i + 1] = lg; closedPng.data[i + 2] = lb;
              closedPng.data[i + 3] = a;
            }
          }
        }
      };
      const steps = Math.max(120, Math.round(halfW * 2.6));
      for (let s = 0; s <= steps; s++) {
        const t = -1.05 + (2.10 * s) / steps;
        const x = eyeCx + t * halfW;
        const y = archY(t);
        const thick = Math.max(2, sclH * 0.068 * clamp(1 - Math.abs(t) * 0.45, 0.28, 1));
        stamp(x, y, thick, 1);
      }
      // Subtle winged outer eyeliner flick
      for (let s = 0; s <= 40; s++) {
        const f = s / 40;
        const t = sideDir * (0.95 + f * 0.22);
        const x = eyeCx + t * halfW;
        const y = archY(sideDir * 0.95) - f * f * sclH * 0.10;
        stamp(x, y, Math.max(1, sclH * 0.042 * (1 - f * 0.82)), 1 - f * 0.15);
      }
      // 5 delicate curved tapered fanned eyelashes along the closed arch
      const lashes = [
        [-0.15, 0.24, 0.05],
        [0.10, 0.30, 0.18],
        [0.35, 0.32, 0.32],
        [0.58, 0.28, 0.46],
        [0.78, 0.22, 0.58],
      ];
      for (const [tOff, lenRatio, outRatio] of lashes) {
        const t0 = tOff * sideDir;
        const bx = eyeCx + t0 * halfW;
        const by = archY(t0);
        const len = sclH * lenRatio;
        const lSteps = Math.max(30, Math.round(len * 1.5));
        for (let s = 0; s <= lSteps; s++) {
          const f = s / lSteps;
          const lx = bx + sideDir * (outRatio * f + 0.18 * f * f) * len;
          const ly = by - (f - 0.12 * f * f) * len;
          const rad = Math.max(0.8, sclH * 0.042 * Math.pow(1 - f, 1.25));
          stamp(lx, ly, rad, 1 - f * 0.12);
        }
      }
    }

    return {
      scleraPng,
      irisPng,
      hlMainPng,
      hlSubPng,
      lashesUpperPng,
      lashesLowerPng,
      closedPng,
      starryPng,
      browPng,
      center: [Number(eyeCx.toFixed(2)), Number(eyeCy.toFixed(2))],
      irisCenter: [Number(irisCx.toFixed(2)), Number(irisCy.toFixed(2))],
      scleraSize: [sclW, sclH],
      irisSize: [irisW, irisH],
    };
  };

  return { eyeR: buildSide(false), eyeL: buildSide(true) };
}

export function bakeUnderEyeMakeup(hiEye, palette = {}) {
  const { scleraPng, lashesLowerPng, closedPng } = hiEye;
  const EW = scleraPng.width, EH = scleraPng.height;
  const sb = alphaBounds(scleraPng, 20);
  if (!sb) return { lowerWithMakeup: lashesLowerPng, closedWithMakeup: closedPng };
  const flushRgb = palette.flush ?? [214, 152, 170];
  const puffRgb = palette.puff ?? [252, 238, 244];
  const glossRgb = palette.gloss ?? [255, 250, 252];
  const creaseRgb = palette.crease ?? [174, 118, 134];
  const strength = palette.strength ?? 1.0;

  const overPixel = (png, idx, sr, sg, sbC, sa) => {
    if (sa <= 0) return;
    const a = clamp(sa, 0, 1);
    const da = png.data[idx + 3] / 255;
    const outA = a + da * (1 - a);
    if (outA <= 0) return;
    png.data[idx] = Math.round((sr * a + png.data[idx] * da * (1 - a)) / outA);
    png.data[idx + 1] = Math.round((sg * a + png.data[idx + 1] * da * (1 - a)) / outA);
    png.data[idx + 2] = Math.round((sbC * a + png.data[idx + 2] * da * (1 - a)) / outA);
    png.data[idx + 3] = Math.round(outA * 255);
  };

  const sclW = sb.maxX - sb.minX + 1;
  const sclH = sb.maxY - sb.minY + 1;
  const eyeCx = (sb.minX + sb.maxX) * 0.5;
  const eyeCy = (sb.minY + sb.maxY) * 0.5;
  const ext = Math.round(sclW * 0.18);
  const x0 = Math.max(0, sb.minX - ext);
  const x1 = Math.min(EW - 1, sb.maxX + ext);

  const rawBot = new Float32Array(EW).fill(-1);
  for (let x = sb.minX; x <= sb.maxX; x++) {
    for (let y = sb.maxY; y >= sb.minY; y--) {
      if (scleraPng.data[(y * EW + x) * 4 + 3] > 20) { rawBot[x] = y; break; }
    }
  }
  const slopeL = (rawBot[Math.min(sb.maxX, sb.minX + 18)] - rawBot[sb.minX]) / 18;
  const slopeR = (rawBot[sb.maxX] - rawBot[Math.max(sb.minX, sb.maxX - 18)]) / 18;
  for (let x = x0; x < sb.minX; x++) rawBot[x] = rawBot[sb.minX] + (x - sb.minX) * slopeL * 0.6;
  for (let x = sb.maxX + 1; x <= x1; x++) rawBot[x] = rawBot[sb.maxX] + (x - sb.maxX) * slopeR * 0.6;

  const botY = new Float32Array(EW);
  for (let x = x0; x <= x1; x++) {
    let sum = 0, cnt = 0;
    for (let k = -12; k <= 12; k++) {
      const xx = clamp(x + k, x0, x1);
      if (rawBot[xx] >= 0) { sum += rawBot[xx]; cnt++; }
    }
    botY[x] = cnt > 0 ? sum / cnt : sb.maxY;
  }

  const paintMakeup = (dst, contourY, skipSclera, str) => {
    for (let x = x0; x <= x1; x++) {
      const t = (x - eyeCx) / (sclW * 0.5);
      const absT = Math.abs(t);
      if (absT > 1.05) continue;
      const hEnv = absT <= 0.78 ? 1.0 : Math.max(0, 1 - (absT - 0.78) / 0.27);
      const by = contourY[x];
      const yStart = Math.max(0, Math.floor(by - 2));
      const yEnd = Math.min(EH - 1, Math.ceil(by + sclH * 0.55));
      for (let y = yStart; y <= yEnd; y++) {
        const i = (y * EW + x) * 4;
        if (skipSclera && scleraPng.data[i + 3] > 20) continue;
        const dy = y - by;
        const innerFlush = Math.exp(-0.5 * ((dy - sclH * 0.06) / (sclH * 0.095)) ** 2) * hEnv * 0.54 * str;
        overPixel(dst, i, flushRgb[0], flushRgb[1], flushRgb[2], innerFlush);
        const blend = Math.exp(-0.5 * ((dy - sclH * 0.16) / (sclH * 0.13)) ** 2) * hEnv * 0.30 * str;
        overPixel(dst, i, flushRgb[0], flushRgb[1], flushRgb[2], blend);
        const sheen = Math.exp(-0.5 * (t / 0.30) ** 2 - 0.5 * ((dy - sclH * 0.17) / (sclH * 0.055)) ** 2) * 0.16 * str;
        overPixel(dst, i, puffRgb[0], puffRgb[1], puffRgb[2], sheen);
        const creaseTaper = absT > 0.85 ? Math.max(0, 1 - (absT - 0.85) / 0.20) : 1;
        const crease = Math.exp(-0.5 * ((dy - sclH * 0.28) / (sclH * 0.048)) ** 2) * Math.exp(-0.5 * (t / 0.70) ** 2) * creaseTaper * 0.18 * str;
        overPixel(dst, i, creaseRgb[0], creaseRgb[1], creaseRgb[2], crease);
      }
    }
  };

  const lowerWithMakeup = createEmpty(EW, EH);
  paintMakeup(lowerWithMakeup, botY, true, strength);
  for (let i = 0; i < EW * EH * 4; i += 4) {
    if (lashesLowerPng.data[i + 3] > 0) {
      overPixel(lowerWithMakeup, i, lashesLowerPng.data[i], lashesLowerPng.data[i + 1], lashesLowerPng.data[i + 2], lashesLowerPng.data[i + 3] / 255);
    }
  }

  const closedWithMakeup = createEmpty(EW, EH);
  const closedBot = new Float32Array(EW);
  for (let x = x0; x <= x1; x++) {
    const t = clamp((x - eyeCx) / (sclW * 0.55), -1, 1);
    closedBot[x] = eyeCy + sclH * 0.14 - (1 - t * t) * sclH * 0.12;
  }
  paintMakeup(closedWithMakeup, closedBot, false, strength * 0.85);
  for (let i = 0; i < EW * EH * 4; i += 4) {
    if (closedPng.data[i + 3] > 0) {
      overPixel(closedWithMakeup, i, closedPng.data[i], closedPng.data[i + 1], closedPng.data[i + 2], closedPng.data[i + 3] / 255);
    }
  }
  return { lowerWithMakeup, closedWithMakeup };
}
