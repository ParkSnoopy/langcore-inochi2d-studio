// Rig fidelity gate: composites the neutral pose of a rig.json and checks
// anatomical integrity (eyes, shoulders, hair speckles) against the master sheet.
// Usage:
//   node scripts/check-rig-fidelity.mjs <rig.json> <master.png> [--max 24] [--dump out.png]
import fs from 'fs';
import path from 'path';
import { PNG } from 'pngjs';
import { alphaBounds, findConnectedComponents } from './rigkit/index.mjs';

const args = process.argv.slice(2);
const flag = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const [rigPath, masterPath] = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
if (!rigPath || !masterPath) {
  console.error('Usage: check-rig-fidelity.mjs <rig.json> <master.png> [--max N] [--dump out.png]');
  process.exit(2);
}

const MAX = Number(flag('--max', 24));
const rig = JSON.parse(fs.readFileSync(rigPath, 'utf8'));
const master = PNG.sync.read(fs.readFileSync(masterPath));
const { canvasWidth: W, canvasHeight: H } = rig;
if (master.width !== W || master.height !== H) {
  console.error(`master is ${master.width}x${master.height}, rig canvas is ${W}x${H}`);
  process.exit(2);
}

const ALT = /_(closed|starry)$|^mouth_(cavity|tongue|teeth|lip_open|pout)$/;
const publicDir = path.resolve(path.dirname(rigPath), '..', '..');
const neutralParts = rig.parts
  .filter((p) => p.visible !== false && !ALT.test(p.id))
  .sort((a, b) => a.zIndex - b.zIndex);

const partImages = new Map();
for (const p of rig.parts) {
  const imgPath = path.join(publicDir, p.src.replace(/^\.\//, ''));
  if (fs.existsSync(imgPath)) {
    partImages.set(p.id, PNG.sync.read(fs.readFileSync(imgPath)));
  }
}

function compositeParts(partsList, rotateMap = null) {
  const buf = new Float32Array(W * H * 4);
  for (const p of partsList) {
    const img = partImages.get(p.id);
    if (!img) continue;
    const opacity = p.opacity ?? 1;
    const rot = rotateMap?.get(p.id);
    if (!rot) {
      const bw = Math.max(1, Math.round(p.bounds.w));
      const bh = Math.max(1, Math.round(p.bounds.h));
      for (let y = 0; y < bh; y++) {
        const sy = Math.min(img.height - 1, Math.floor((y / bh) * img.height));
        for (let x = 0; x < bw; x++) {
          const sx = Math.min(img.width - 1, Math.floor((x / bw) * img.width));
          const si = (sy * img.width + sx) * 4;
          const sa = (img.data[si + 3] / 255) * opacity;
          if (!sa) continue;
          const X = Math.round(p.bounds.x) + x;
          const Y = Math.round(p.bounds.y) + y;
          if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
          const di = (Y * W + X) * 4;
          const da = buf[di + 3];
          const oa = sa + da * (1 - sa);
          for (let k = 0; k < 3; k++) {
            buf[di + k] = (img.data[si + k] * sa + buf[di + k] * da * (1 - sa)) / oa;
          }
          buf[di + 3] = oa;
        }
      }
    } else {
      const [px, py] = p.pivot ?? [p.bounds.x + p.bounds.w / 2, p.bounds.y];
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      const bx0 = Math.round(p.bounds.x);
      const by0 = Math.round(p.bounds.y);
      // Inverse map bounding box around rotated part
      const corners = [
        [bx0, by0],
        [bx0 + img.width, by0],
        [bx0, by0 + img.height],
        [bx0 + img.width, by0 + img.height],
      ].map(([cx, cy]) => {
        const dx = cx - px;
        const dy = cy - py;
        return [px + dx * cos - dy * sin, py + dx * sin + dy * cos];
      });
      const minX = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0]))));
      const maxX = Math.min(W - 1, Math.ceil(Math.max(...corners.map((c) => c[0]))));
      const minY = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1]))));
      const maxY = Math.min(H - 1, Math.ceil(Math.max(...corners.map((c) => c[1]))));

      for (let Y = minY; Y <= maxY; Y++) {
        for (let X = minX; X <= maxX; X++) {
          const dx = X - px;
          const dy = Y - py;
          const sx = Math.round(px + dx * cos + dy * sin) - bx0;
          const sy = Math.round(py - dx * sin + dy * cos) - by0;
          if (sx < 0 || sy < 0 || sx >= img.width || sy >= img.height) continue;
          const si = (sy * img.width + sx) * 4;
          const sa = (img.data[si + 3] / 255) * opacity;
          if (!sa) continue;
          const di = (Y * W + X) * 4;
          const da = buf[di + 3];
          const oa = sa + da * (1 - sa);
          for (let k = 0; k < 3; k++) {
            buf[di + k] = (img.data[si + k] * sa + buf[di + k] * da * (1 - sa)) / oa;
          }
          buf[di + 3] = oa;
        }
      }
    }
  }
  return buf;
}

const base = compositeParts(neutralParts);

function regionMetrics(x0, y0, x1, y1) {
  let sum = 0;
  let badPixels = 0;
  let totalPixels = 0;
  let holes = 0;
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
      const i = (y * W + x) * 4;
      const ma = master.data[i + 3] / 255;
      const ra = base[i + 3];
      if (ma > 0.9 && ra < 0.5) holes++;
      let pixDiff = 0;
      for (let k = 0; k < 3; k++) {
        const m = master.data[i + k] * ma + 255 * (1 - ma);
        const r = base[i + k] * ra + 255 * (1 - ra);
        pixDiff += Math.abs(m - r);
      }
      sum += pixDiff;
      if (pixDiff / 3 > 45) badPixels++;
      totalPixels++;
    }
  }
  return {
    meanDiff: totalPixels ? sum / (totalPixels * 3) : 0,
    pctBad: totalPixels ? (badPixels / totalPixels) * 100 : 0,
    holes,
  };
}

const [elx, ely] = rig.eyeLCenter;
const [erx, ery] = rig.eyeRCenter;
const [nx, ny] = rig.neckPivot;
const regions = {
  'eye L': { box: [elx - 30, ely - 26, elx + 30, ely + 26], maxBadPct: 10.0 },
  'eye R': { box: [erx - 30, ery - 26, erx + 30, ery + 26], maxBadPct: 10.0 },
  'shoulders': { box: [nx - 110, ny, nx + 110, ny + 80], maxBadPct: 10.0 },
  'face': { box: [Math.min(elx, erx) - 50, Math.min(ely, ery) - 40, Math.max(elx, erx) + 50, ny], maxBadPct: 6.0 },
};

let failed = false;
for (const [name, cfg] of Object.entries(regions)) {
  const m = regionMetrics(...cfg.box.map(Math.round));
  const badMean = m.meanDiff > MAX;
  const badPct = m.pctBad > cfg.maxBadPct;
  const badHoles = name === 'shoulders' && m.holes > 15;
  const bad = badMean || badPct || badHoles;
  failed ||= bad;
  console.log(
    `${bad ? 'FAIL' : 'ok  '} ${name.padEnd(10)} mean|diff|=${m.meanDiff.toFixed(1)} (max ${MAX}), tail(>45)=${m.pctBad.toFixed(1)}% (max ${cfg.maxBadPct}%)${name === 'shoulders' ? `, holes=${m.holes}` : ''}`
  );
}

// Anatomical eye checks (only when standard eye parts exist)
for (const side of ['L', 'R']) {
  const sclPart = rig.parts.find((p) => p.id === `eye_${side}_sclera`);
  const lashPart = rig.parts.find((p) => p.id === `eye_${side}_lashes_upper`);
  const irisPart = rig.parts.find((p) => p.id === `eye_${side}_iris`);
  const lowerPart = rig.parts.find((p) => p.id === `eye_${side}_lashes_lower`);
  const creasePart = rig.parts.find((p) => p.id === `eye_${side}_crease`);

  if (sclPart && lashPart) {
    const sclImg = partImages.get(sclPart.id);
    const lashImg = partImages.get(lashPart.id);
    const sclBox = sclImg ? alphaBounds(sclImg, 20) : null;
    const lashBox = lashImg ? alphaBounds(lashImg, 20) : null;
    if (sclBox && lashBox) {
      const sclTop = Math.round(sclPart.bounds.y) + sclBox.minY;
      const lashTop = Math.round(lashPart.bounds.y) + lashBox.minY;
      if (sclTop < lashTop - 1) {
        failed = true;
        console.log(`FAIL eye ${side} sclera top (${sclTop}) peeks above upper lash (${lashTop})`);
      }
    }
  }

  if (irisPart) {
    const irisImg = partImages.get(irisPart.id);
    if (irisImg) {
      const comps = findConnectedComponents(irisImg, 20);
      const totalOpaque = comps.reduce((s, c) => s + c.count, 0);
      const top = comps[0];
      if (!top || totalOpaque === 0) {
        failed = true;
        console.log(`FAIL eye ${side} iris is empty`);
      } else {
        const ratio = top.count / totalOpaque;
        const bw = top.maxX - top.minX + 1;
        const bh = top.maxY - top.minY + 1;
        const fillRatio = top.count / (bw * bh);
        if (ratio < 0.9 || fillRatio < 0.55) {
          failed = true;
          console.log(
            `FAIL eye ${side} iris fragmented/notched (main=${(ratio * 100).toFixed(0)}%, fill=${fillRatio.toFixed(2)})`
          );
        }
      }
    }
  }

  for (const part of [lashPart, lowerPart, creasePart]) {
    if (!part) continue;
    const img = partImages.get(part.id);
    if (!img) continue;
    const comps = findConnectedComponents(img, 20);
    const speckles = comps.filter((c) => c.count < 8).length;
    if (speckles > 2) {
      failed = true;
      console.log(`FAIL ${part.id} has ${speckles} stray speckle islands (max 2)`);
    }
  }

  // Upper-lash iris-leak & sclera-iris coverage gates
  if (irisPart && lashPart) {
    const irisImg = partImages.get(irisPart.id);
    const lashImg = partImages.get(lashPart.id);
    const ib = irisImg ? alphaBounds(irisImg, 120) : null;
    if (irisImg && lashImg && ib) {
      const cx = (ib.minX + ib.maxX) * 0.5;
      const cy = (ib.minY + ib.maxY) * 0.5;
      const rx = Math.max(1, (ib.maxX - ib.minX) * 0.325);
      const ry = Math.max(1, (ib.maxY - ib.minY) * 0.325);
      let coreTotal = 0, coreOverlap = 0;
      for (let y = ib.minY; y <= ib.maxY; y++) {
        for (let x = ib.minX; x <= ib.maxX; x++) {
          if (Math.hypot((x - cx) / rx, (y - cy) / ry) > 1) continue;
          if (irisImg.data[(y * irisImg.width + x) * 4 + 3] < 120) continue;
          coreTotal++;
          const lx = Math.floor(((irisPart.bounds.x + (x / irisImg.width) * irisPart.bounds.w - lashPart.bounds.x) / lashPart.bounds.w) * lashImg.width);
          const ly = Math.floor(((irisPart.bounds.y + (y / irisImg.height) * irisPart.bounds.h - lashPart.bounds.y) / lashPart.bounds.h) * lashImg.height);
          if (lx >= 0 && ly >= 0 && lx < lashImg.width && ly < lashImg.height) {
            if (lashImg.data[(ly * lashImg.width + lx) * 4 + 3] >= 60) coreOverlap++;
          }
        }
      }
      if (coreTotal > 0 && coreOverlap / coreTotal > 0.12) {
        failed = true;
        console.log(`FAIL eye ${side} upper lash overlaps ${(coreOverlap / coreTotal * 100).toFixed(1)}% of iris core (max 12%)`);
      }
    }
  }

  if (irisPart && sclPart) {
    const irisImg = partImages.get(irisPart.id);
    const sclImg = partImages.get(sclPart.id);
    if (irisImg && sclImg) {
      let irisOpaque = 0, covered = 0;
      for (let y = 0; y < irisImg.height; y++) {
        for (let x = 0; x < irisImg.width; x++) {
          if (irisImg.data[(y * irisImg.width + x) * 4 + 3] < 120) continue;
          irisOpaque++;
          const sx = Math.floor(((irisPart.bounds.x + (x / irisImg.width) * irisPart.bounds.w - sclPart.bounds.x) / sclPart.bounds.w) * sclImg.width);
          const sy = Math.floor(((irisPart.bounds.y + (y / irisImg.height) * irisPart.bounds.h - sclPart.bounds.y) / sclPart.bounds.h) * sclImg.height);
          if (sx >= 0 && sy >= 0 && sx < sclImg.width && sy < sclImg.height) {
            if (sclImg.data[(sy * sclImg.width + sx) * 4 + 3] >= 40) covered++;
          }
        }
      }
      if (irisOpaque > 0 && covered / irisOpaque < 0.82) {
        failed = true;
        console.log(`FAIL eye ${side} sclera covers only ${(covered / irisOpaque * 100).toFixed(1)}% of iris (min 82%)`);
      }
    }
  }
}

// Effective eye-gaze travel gate (checks sibling src/characters/<packId>/pack.json if present)
{
  const packId = path.basename(path.dirname(rigPath));
  const packJsonPath = path.resolve(publicDir, '..', 'src', 'characters', packId, 'pack.json');
  const sclL = rig.parts.find((p) => p.id === 'eye_L_sclera');
  const sclR = rig.parts.find((p) => p.id === 'eye_R_sclera');
  if (fs.existsSync(packJsonPath) && (sclL || sclR)) {
    const pack = JSON.parse(fs.readFileSync(packJsonPath, 'utf8'));
    const avgW = sclL && sclR ? (sclL.bounds.w + sclR.bounds.w) * 0.5 : (sclL ?? sclR).bounds.w;
    const scaleX = Math.max(0.48, Math.min(1.0, avgW / 64));
    const irisX = pack?.render?.eyeGaze?.irisX ?? 9.5;
    const effX = irisX * scaleX;
    if (effX < 7.5) {
      failed = true;
      console.log(`FAIL eye gaze travel too small: effective irisX=${effX.toFixed(1)}px (min 7.5px)`);
    }
  }
}

// Rotated arm seam check (+10 deg R, -10 deg L)
const armR = rig.parts.find((p) => p.id === 'arm_R');
const armL = rig.parts.find((p) => p.id === 'arm_L');
if (armR && armL) {
  const rotMap = new Map([
    ['arm_R', (10 * Math.PI) / 180],
    ['arm_L', (-10 * Math.PI) / 180],
  ]);
  const rotBuf = compositeParts(neutralParts, rotMap);
  const sx0 = Math.max(0, Math.round(nx - 105));
  const sx1 = Math.min(W, Math.round(nx + 105));
  const sy0 = Math.max(0, Math.round(ny + 6));
  const sy1 = Math.min(H, Math.round(ny + 65));
  let rotGaps = 0;
  for (let y = sy0; y < sy1; y++) {
    for (let x = sx0; x < sx1; x++) {
      const i = (y * W + x) * 4;
      if (master.data[i + 3] > 230 && rotBuf[i + 3] < 0.4) {
        rotGaps++;
      }
    }
  }
  if (rotGaps > 25) {
    failed = true;
    console.log(`FAIL rotated-arm shoulder seam has ${rotGaps} gap pixels (max 25)`);
  }
}

// Braid / side-hair speckle check
for (const sideId of ['hair_side_R', 'hair_side_L']) {
  const img = partImages.get(sideId);
  if (!img) continue;
  const comps = findConnectedComponents(img, 20);
  const speckles = comps.filter((c) => c.count < 12).length;
  if (speckles > 4) {
    failed = true;
    console.log(`FAIL ${sideId} has ${speckles} stray speckle islands (max 4)`);
  }
}

// 4x Zoomed Diagnostic Contact Sheet (--dump out.png):
// 3 columns (Master | Rig Neutral | Diff Heatmap) x 2 rows (Eyes 4x | Shoulders 4x)
const dump = flag('--dump', '');
if (dump) {
  const S = 4;
  const eyeX0 = Math.max(0, Math.round(Math.min(elx, erx) - 42));
  const eyeX1 = Math.min(W, Math.round(Math.max(elx, erx) + 42));
  const eyeY0 = Math.max(0, Math.round(Math.min(ely, ery) - 28));
  const eyeY1 = Math.min(H, Math.round(Math.max(ely, ery) + 26));

  const shX0 = Math.max(0, Math.round(nx - 115));
  const shX1 = Math.min(W, Math.round(nx + 115));
  const shY0 = Math.max(0, Math.round(ny - 12));
  const shY1 = Math.min(H, Math.round(ny + 80));

  const rowW = Math.max(eyeX1 - eyeX0, shX1 - shX0) * S;
  const eyeH = (eyeY1 - eyeY0) * S;
  const shH = (shY1 - shY0) * S;
  const out = new PNG({ width: rowW * 3, height: eyeH + shH });
  out.data.fill(240);

  const drawRow = (x0, x1, y0, y1, destY) => {
    const rw = x1 - x0;
    const rh = y1 - y0;
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const i = ((y0 + y) * W + (x0 + x)) * 4;
        const ma = master.data[i + 3] / 255;
        const ra = base[i + 3];
        let diff = 0;
        const mr = [0, 0, 0];
        const rr = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
          mr[k] = Math.round(master.data[i + k] * ma + 235 * (1 - ma));
          rr[k] = Math.round(base[i + k] * ra + 235 * (1 - ra));
          diff += Math.abs(mr[k] - rr[k]);
        }
        const heat = Math.min(255, Math.round((diff / 3) * 3));
        const hr = [heat, Math.max(0, 80 - heat), Math.max(0, 120 - heat)];

        for (let sy = 0; sy < S; sy++) {
          for (let sx = 0; sx < S; sx++) {
            const py = destY + y * S + sy;
            const pxBase = x * S + sx;
            for (const [col, rgb] of [
              [0, mr],
              [1, rr],
              [2, hr],
            ]) {
              const o = (py * out.width + col * rowW + pxBase) * 4;
              out.data[o] = rgb[0];
              out.data[o + 1] = rgb[1];
              out.data[o + 2] = rgb[2];
              out.data[o + 3] = 255;
            }
          }
        }
      }
    }
  };

  drawRow(eyeX0, eyeX1, eyeY0, eyeY1, 0);
  drawRow(shX0, shX1, shY0, shY1, eyeH);
  fs.writeFileSync(dump, PNG.sync.write(out));
}

process.exit(failed ? 1 : 0);
