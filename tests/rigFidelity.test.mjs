import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PNG } from 'pngjs';

const SCRIPT = path.resolve('scripts/check-rig-fidelity.mjs');

function solid(w, h, rgb, box) {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inside = !box || (x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h);
      const i = (y * w + x) * 4;
      png.data[i] = rgb[0];
      png.data[i + 1] = rgb[1];
      png.data[i + 2] = rgb[2];
      png.data[i + 3] = inside ? 255 : 0;
    }
  }
  return png;
}

function fixture(partX) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fidelity-'));
  const pub = path.join(dir, 'public');
  fs.mkdirSync(path.join(pub, 'characters', 'x', 'parts'), { recursive: true });
  const W = 200;
  const H = 200;
  const box = { x: 60, y: 40, w: 80, h: 120 };
  fs.writeFileSync(path.join(dir, 'master.png'), PNG.sync.write(solid(W, H, [200, 90, 90], box)));
  const part = solid(box.w, box.h, [200, 90, 90]);
  fs.writeFileSync(path.join(pub, 'characters', 'x', 'parts', 'body.png'), PNG.sync.write(part));
  const rig = {
    schema: 2,
    canvasWidth: W,
    canvasHeight: H,
    neckPivot: [100, 60],
    eyeLCenter: [120, 80],
    eyeRCenter: [80, 80],
    parts: [
      {
        id: 'body',
        zIndex: 0,
        src: './characters/x/parts/body.png',
        bounds: { x: partX, y: box.y, w: box.w, h: box.h },
      },
    ],
  };
  const rigPath = path.join(pub, 'characters', 'x', 'rig.json');
  fs.writeFileSync(rigPath, JSON.stringify(rig));
  return { rigPath, masterPath: path.join(dir, 'master.png') };
}

test('check-rig-fidelity passes aligned parts and fails shifted parts', () => {
  const ok = fixture(60);
  assert.equal(spawnSync('node', [SCRIPT, ok.rigPath, ok.masterPath]).status, 0);
  const bad = fixture(100);
  assert.equal(spawnSync('node', [SCRIPT, bad.rigPath, bad.masterPath]).status, 1);
});

test('check-rig-fidelity fails on sclera peeking above lash, split iris, and shoulder hole', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fidelity-defects-'));
  try {
    const pub = path.join(dir, 'public');
    fs.mkdirSync(path.join(pub, 'characters', 'x', 'parts'), { recursive: true });
    const W = 240;
    const H = 240;
    // Master covers body + eyes smoothly
    const master = solid(W, H, [220, 200, 190], { x: 20, y: 20, w: 200, h: 200 });
    fs.writeFileSync(path.join(dir, 'master.png'), PNG.sync.write(master));

    const writePart = (id, img) => {
      fs.writeFileSync(path.join(pub, 'characters', 'x', 'parts', `${id}.png`), PNG.sync.write(img));
    };

    writePart('body', solid(200, 200, [220, 200, 190]));
    // Sclera top at y=40 while upper lash top at y=50 -> peeks above lash!
    writePart('eye_L_sclera', solid(30, 20, [250, 250, 250]));
    writePart('eye_L_lashes_upper', solid(30, 8, [40, 30, 30]));
    // Split iris (two disconnected bars)
    const splitIris = new PNG({ width: 20, height: 20 });
    for (let y = 0; y < 20; y++) {
      for (let x = 0; x < 20; x++) {
        if (y < 6 || y > 13) {
          const i = (y * 20 + x) * 4;
          splitIris.data[i] = 70;
          splitIris.data[i + 1] = 110;
          splitIris.data[i + 2] = 90;
          splitIris.data[i + 3] = 255;
        }
      }
    }
    writePart('eye_L_iris', splitIris);

    const rig = {
      schema: 2,
      canvasWidth: W,
      canvasHeight: H,
      neckPivot: [120, 120],
      eyeLCenter: [150, 60],
      eyeRCenter: [90, 60],
      parts: [
        { id: 'body', zIndex: 0, src: './characters/x/parts/body.png', bounds: { x: 20, y: 20, w: 200, h: 200 } },
        { id: 'eye_L_sclera', zIndex: 1, src: './characters/x/parts/eye_L_sclera.png', bounds: { x: 135, y: 40, w: 30, h: 20 } },
        { id: 'eye_L_iris', zIndex: 2, src: './characters/x/parts/eye_L_iris.png', bounds: { x: 140, y: 50, w: 20, h: 20 } },
        { id: 'eye_L_lashes_upper', zIndex: 3, src: './characters/x/parts/eye_L_lashes_upper.png', bounds: { x: 135, y: 50, w: 30, h: 8 } },
      ],
    };
    const rigPath = path.join(pub, 'characters', 'x', 'rig.json');
    fs.writeFileSync(rigPath, JSON.stringify(rig));

    const res = spawnSync('node', [SCRIPT, rigPath, path.join(dir, 'master.png')], { encoding: 'utf8' });
    assert.equal(res.status, 1);
    assert.match(res.stdout, /sclera top .* peeks above upper lash/);
    assert.match(res.stdout, /iris fragmented\/notched/);

    // Also test shoulder coverage hole
    const holeBody = solid(200, 200, [220, 200, 190]);
    for (let y = 110; y < 140; y++) {
      for (let x = 20; x < 45; x++) {
        holeBody.data[(y * 200 + x) * 4 + 3] = 0;
      }
    }
    writePart('body', holeBody);
    rig.parts = [{ id: 'body', zIndex: 0, src: './characters/x/parts/body.png', bounds: { x: 20, y: 20, w: 200, h: 200 } }];
    fs.writeFileSync(rigPath, JSON.stringify(rig));
    const resHole = spawnSync('node', [SCRIPT, rigPath, path.join(dir, 'master.png')], { encoding: 'utf8' });
    assert.equal(resHole.status, 1);
    assert.match(resHole.stdout, /holes=/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
