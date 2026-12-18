import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { PNG } from 'pngjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function collectParts(node, out = []) {
  if (node.type === 'Part') out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectParts(child, out);
  }
  return out;
}

test('writeInpBinary writes valid Inochi2D v0.8.7 TRNSRTS + TEX_SECT container', async () => {
  const { IN_TEX_PNG, writeInpBinary } = await import('../src/export/inochi2dExport.ts');

  const puppet = { meta: { name: 'Demo', version: 'v0.8.7' }, param: [] };
  const tex0 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const tex1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 4, 5]);
  const bin = writeInpBinary(puppet, [tex0, tex1]);
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);

  assert.equal(new TextDecoder().decode(bin.subarray(0, 7)), 'TRNSRTS');
  assert.equal(bin[7], 0);

  const jsonLen = view.getUint32(8, false);
  const jsonText = new TextDecoder().decode(bin.subarray(12, 12 + jsonLen));
  assert.deepEqual(JSON.parse(jsonText), puppet);

  let off = 12 + jsonLen;
  assert.equal(new TextDecoder().decode(bin.subarray(off, off + 8)), 'TEX_SECT');
  off += 8;

  const texCount = view.getUint32(off, false);
  assert.equal(texCount, 2);
  off += 4;

  for (const expected of [tex0, tex1]) {
    const len = view.getUint32(off, false);
    off += 4;
    const type = bin[off++];
    assert.equal(type, IN_TEX_PNG);
    assert.equal(len, expected.length);
    assert.deepEqual(bin.subarray(off, off + len), expected);
    off += len;
  }
  assert.equal(off, bin.length);
});

test('rig generator exports a supplied nose and removes it on a nose-free rebuild', async t => {
  const { parseRigManifest } = await import('../src/characters/parseRig.ts');
  const { buildInochi2DPuppet } = await import('../src/export/inochi2dExport.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nose-rig-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const layers = path.join(root, 'scratch/nb3_v3');
  const out = path.join(root, 'model');
  fs.mkdirSync(layers, { recursive: true });
  const canvas = new PNG({ width: 864, height: 1152 });
  canvas.data.fill(0);
  const blank = PNG.sync.write(canvas);
  for (const file of [
    'langcore_live2d_front_model_1796781780819', 'part_back_hair_1796781983846',
    'part_arms_sleeves_v2_1796783110666', 'part_front_hair_v3_1796782065067',
    'part_cat_ears_1796781977883', 'part_features_neutral_1796781972904', 'part_expr_alt_1796781987800',
  ]) fs.writeFileSync(path.join(root, `${file}.png`), blank);
  for (const layer of ['body_inner', 'jacket_torso', 'shoulder_straps', 'skirt_pleated', 'hip_accessories',
    'hair_bangs', 'hair_sides', 'face_earless', 'ears_only', 'mouth_pout_o', 'eyes_starry']) {
    fs.writeFileSync(path.join(layers, `nb3_${layer}.png`), blank);
  }
  const run = () => spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts/process_rig.mjs')], {
    env: { ...process.env, RIG_SRC_DIR: root, RIG_OUT_DIR: out }, encoding: 'utf8',
  });
  const source = path.join(layers, 'nb3_nose.png');
  const texture = path.join(out, 'parts/nose.png');
  canvas.data.fill(255, (304 * 864 + 431) * 4, (304 * 864 + 432) * 4);
  fs.writeFileSync(source, PNG.sync.write(canvas));
  for (const present of [true, false]) {
    if (!present) fs.unlinkSync(source);
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const raw = JSON.parse(fs.readFileSync(path.join(out, 'rig.json'), 'utf8'));
    const manifest = parseRigManifest(raw, 'test-pack');
    const puppet = buildInochi2DPuppet({ manifest, characterName: manifest.modelName });
    assert.equal(collectParts(puppet.nodes).filter(p => p.name === 'nose').length, Number(present));
    assert.equal(fs.existsSync(texture), present);
    if (present) {
      assert.deepEqual(raw.parts.find(p => p.id === 'nose').bounds, { x: 427, y: 300, w: 9, h: 9 });
      fs.writeFileSync(source, blank);
      assert.match(run().stderr, /Expected visible nose artwork/);
      assert.ok(fs.existsSync(texture));
    }
  }
});

test('buildInochi2DPuppet converts public/model/rig.json into valid v0.8.7 puppet tree', async () => {
  const { parseRigManifest } = await import('../src/characters/parseRig.ts');
  const { buildInochi2DPuppet, INOCHI_VERSION, NO_TEXTURE, NO_THUMBNAIL } = await import(
    '../src/export/inochi2dExport.ts'
  );

  const rawRig = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'public/model/rig.json'), 'utf-8')
  );
  const manifest = parseRigManifest(rawRig, 'test-pack');
  const puppet = buildInochi2DPuppet({ manifest, characterName: manifest.modelName });

  assert.equal(puppet.meta.name, manifest.modelName);
  assert.equal(puppet.meta.version, INOCHI_VERSION);
  assert.equal(puppet.meta.rights, null);
  assert.equal(puppet.meta.thumbnailId, NO_THUMBNAIL);
  assert.deepEqual(puppet.physics, { pixelsPerMeter: 1000, gravity: 9.8 });
  assert.deepEqual(puppet.automation, []);
  assert.deepEqual(Object.keys(puppet).sort(), ['automation', 'meta', 'nodes', 'param', 'physics']);

  const parts = collectParts(puppet.nodes);
  assert.equal(parts.length, rawRig.parts.length);
  assert.equal(parts.some(part => part.name === 'nose'), rawRig.parts.some(part => part.id === 'nose'));

  const uuidSet = new Set(parts.map((p) => p.uuid));
  assert.equal(uuidSet.size, parts.length);

  const sortedByZ = [...manifest.parts].sort((a, b) => a.zIndex - b.zIndex);
  for (const p of parts) {
    const sortedIdx = sortedByZ.findIndex((m) => m.id === p.name);
    assert.ok(sortedIdx >= 0, `Missing manifest part for ${p.name}`);
    const meta = sortedByZ[sortedIdx];
    assert.equal(p.uuid, 100 + sortedIdx);
    assert.equal(p.zsort, -meta.zIndex);
    assert.deepEqual(p.textures, [sortedIdx + 1]);
    assert.equal('emissionStrength' in p, false);

    const vertCount = (meta.meshRows + 1) * (meta.meshCols + 1);
    assert.equal(p.mesh.verts.length, vertCount * 2);
    assert.equal(p.mesh.uvs.length, vertCount * 2);
    assert.equal(p.mesh.indices.length, meta.meshRows * meta.meshCols * 6);

    if (meta.clipBy) {
      assert.ok(Array.isArray(p.masks) && p.masks.length === 1);
      assert.equal(p.masks[0].mode, 'Mask');
      assert.ok(uuidSet.has(p.masks[0].source));
    }
  }
});

test('buildInochi2DPuppet bakes deform and winning opacity bindings via samplePose', async () => {
  const { parseRigManifest } = await import('../src/characters/parseRig.ts');
  const { buildInochi2DPuppet } = await import('../src/export/inochi2dExport.ts');

  const manifest = parseRigManifest(
    {
      schema: 2,
      modelName: 'SamplerTest',
      canvasWidth: 200,
      canvasHeight: 200,
      headPivot: [100, 100],
      eyeLCenter: [120, 80],
      eyeRCenter: [80, 80],
      mouthCenter: [100, 120],
      parts: [
        {
          id: 'face_base',
          group: 'face',
          zIndex: 0,
          pivot: [100, 100],
          meshCols: 1,
          meshRows: 1,
          src: './face.png',
          bounds: { x: 80, y: 80, w: 40, h: 40 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'eye_L_closed',
          group: 'face',
          zIndex: 1,
          pivot: [120, 80],
          meshCols: 1,
          meshRows: 1,
          src: './eye_closed.png',
          bounds: { x: 110, y: 75, w: 20, h: 10 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'mouth_pout',
          group: 'face',
          zIndex: 2,
          pivot: [100, 120],
          meshCols: 1,
          meshRows: 1,
          src: './pout.png',
          bounds: { x: 90, y: 115, w: 20, h: 10 },
          visible: true,
          opacity: 1,
        },
      ],
    },
    'sample-pack'
  );

  const samplePose = (params) => {
    const out = new Map();
    const dx = params.ParamAngleX * 0.5;
    const dy = params.ParamAngleY * 0.25;
    out.set('face_base', {
      positions: new Float32Array([
        80 + dx, 80 + dy,
        120 + dx, 80 + dy,
        80 + dx, 120 + dy,
        120 + dx, 120 + dy,
      ]),
      opacity: 1,
    });
    out.set('eye_L_closed', {
      positions: new Float32Array([110, 75, 130, 75, 110, 85, 130, 85]),
      opacity: params.ParamEyeLOpen < 0.32 ? (0.32 - params.ParamEyeLOpen) / 0.32 : 0,
    });
    out.set('mouth_pout', {
      positions: new Float32Array([90, 115, 110, 115, 90, 125, 110, 125]),
      opacity: 0,
    });
    return out;
  };

  const puppet = buildInochi2DPuppet({
    manifest,
    characterName: 'SamplerTest',
    samplePose,
  });

  const yawPitch = puppet.param.find((p) => p.name === 'Head:: Yaw-Pitch');
  assert.ok(yawPitch);
  assert.equal(yawPitch.is_vec2, true);
  assert.deepEqual(yawPitch.min, [-1, -1]);
  assert.deepEqual(yawPitch.max, [1, 1]);
  assert.deepEqual(yawPitch.defaults, [0, 0]);
  const faceDeform = yawPitch.bindings.find((b) => b.param_name === 'deform');
  const headTx = yawPitch.bindings.find((b) => b.node === 11 && b.param_name === 'transform.t.x');
  const headTy = yawPitch.bindings.find((b) => b.node === 11 && b.param_name === 'transform.t.y');
  assert.ok(faceDeform && headTx && headTy);
  assert.equal(faceDeform.values.length, 5);
  assert.equal(faceDeform.values[0].length, 5);
  assert.equal(faceDeform.isSet.length, 5);
  assert.equal(faceDeform.isSet[0].length, 5);
  assert.deepEqual(faceDeform.values[2][2][0], [0, 0]);
  assert.ok(Math.abs(headTx.values[4][4] + faceDeform.values[4][4][0][0] - 15) < 0.02);
  assert.ok(Math.abs(headTy.values[4][4] + faceDeform.values[4][4][0][1] - 7.5) < 0.02);

  const eyeBlinkL = puppet.param.find((p) => p.name === 'Eye:: Left:: Blink');
  assert.ok(eyeBlinkL);
  assert.equal(eyeBlinkL.is_vec2, false);
  assert.deepEqual(eyeBlinkL.min, [0, 0]);
  assert.deepEqual(eyeBlinkL.max, [1, 1]);
  assert.deepEqual(eyeBlinkL.defaults, [0, 0]);
  assert.equal(eyeBlinkL.axis_points[1].length, 1);
  assert.equal(eyeBlinkL.bindings.length, 1);
  const eyeOpBinding = eyeBlinkL.bindings.find((b) => b.param_name === 'opacity');
  assert.ok(eyeOpBinding);
  assert.equal(eyeOpBinding.node, 101);
  assert.deepEqual(eyeOpBinding.values, [[0], [0], [0], [0.375], [0.6875], [1]]);
  const parts = collectParts(puppet.nodes);
  const eyeClosedNode = parts.find((p) => p.name === 'eye_L_closed');
  const mouthPoutNode = parts.find((p) => p.name === 'mouth_pout');
  assert.equal(eyeClosedNode?.opacity, 1);
  assert.equal(mouthPoutNode?.enabled, false);
  assert.equal(mouthPoutNode?.opacity, 0);
});

test('premultiplyRgba and encodePngRgba clear transparent RGB and round-trip via pngjs', async () => {
  const { PNG } = await import('pngjs');
  const { encodePngRgba, premultiplyRgba } = await import('../src/export/inochi2dExport.ts');

  const rgba = new Uint8Array([
    200, 180, 160, 0,
    200, 100, 50, 128,
  ]);
  const premul = premultiplyRgba(rgba);
  assert.deepEqual(Array.from(premul), [0, 0, 0, 0, 100, 50, 25, 128]);

  const pngBytes = await encodePngRgba(2, 1, premul);
  const decoded = PNG.sync.read(Buffer.from(pngBytes));
  assert.equal(decoded.width, 2);
  assert.equal(decoded.height, 1);
  assert.deepEqual(Array.from(decoded.data), Array.from(premul));
});

test('exportInochi2DPuppet defaults to .inx, prepends 1x1 transparent dummy at slot 0, and supports .inp', async () => {
  const { PNG } = await import('pngjs');
  const { parseRigManifest } = await import('../src/characters/parseRig.ts');
  const { exportInochi2DPuppet } = await import('../src/export/inochi2dExport.ts');

  const manifest = parseRigManifest(
    {
      schema: 2,
      modelName: 'ExtTest',
      canvasWidth: 100,
      canvasHeight: 100,
      headPivot: [50, 50],
      eyeLCenter: [60, 40],
      eyeRCenter: [40, 40],
      mouthCenter: [50, 60],
      parts: [
        {
          id: 'face_base',
          group: 'face',
          zIndex: 0,
          pivot: [50, 50],
          meshCols: 1,
          meshRows: 1,
          src: './face.png',
          bounds: { x: 25, y: 25, w: 50, h: 50 },
          visible: true,
          opacity: 1,
        },
      ],
    },
    'ext-pack'
  );

  const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(fakePng, { status: 200 });
  try {
    const resDefault = await exportInochi2DPuppet({ manifest, characterName: 'ExtTest' });
    const resInx = await exportInochi2DPuppet({ manifest, characterName: 'ExtTest', format: 'inx' });
    const resInp = await exportInochi2DPuppet({ manifest, characterName: 'ExtTest', format: 'inp' });

    assert.equal(resDefault.filename, 'ext-pack.inx');
    assert.equal(resInx.filename, 'ext-pack.inx');
    assert.equal(resInp.filename, 'ext-pack.inp');

    const bytesInx = new Uint8Array(await resInx.blob.arrayBuffer());
    const bytesInp = new Uint8Array(await resInp.blob.arrayBuffer());
    assert.deepEqual(bytesInx, bytesInp);
    const dv = new DataView(bytesInx.buffer, bytesInx.byteOffset, bytesInx.byteLength);
    const jsonLen = dv.getUint32(8, false);
    const texOff = 12 + jsonLen;
    assert.equal(new TextDecoder().decode(bytesInx.subarray(texOff, texOff + 8)), 'TEX_SECT');
    assert.equal(dv.getUint32(texOff + 8, false), 2);
    const slot0Len = dv.getUint32(texOff + 12, false);
    const slot0Bytes = bytesInx.subarray(texOff + 17, texOff + 17 + slot0Len);
    const slot0Png = PNG.sync.read(Buffer.from(slot0Bytes));
    assert.equal(slot0Png.width, 1);
    assert.equal(slot0Png.height, 1);
    assert.deepEqual(Array.from(slot0Png.data), [0, 0, 0, 0]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('encodePngRgba drains deflate stream concurrently on large incompressible image', async () => {
  const { PNG } = await import('pngjs');
  const { encodePngRgba } = await import('../src/export/inochi2dExport.ts');

  const w = 256;
  const h = 256;
  const rgba = new Uint8Array(w * h * 4);
  let state = 0x12345678;
  for (let i = 0; i < rgba.length; i += 4) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    rgba[i] = state & 0xff;
    rgba[i + 1] = (state >>> 8) & 0xff;
    rgba[i + 2] = (state >>> 16) & 0xff;
    rgba[i + 3] = 255;
  }

  const pngBytes = await encodePngRgba(w, h, rgba);
  const decoded = PNG.sync.read(Buffer.from(pngBytes));
  assert.equal(decoded.width, w);
  assert.equal(decoded.height, h);
  assert.deepEqual(Buffer.from(decoded.data), Buffer.from(rgba));
});

test('buildInochi2DPuppet uses adaptive subdivided cols/rows/uvs from samplePose', async () => {
  const { parseRigManifest } = await import('../src/characters/parseRig.ts');
  const { buildInochi2DPuppet } = await import('../src/export/inochi2dExport.ts');

  const manifest = parseRigManifest(
    {
      schema: 2,
      modelName: 'SubdivTest',
      canvasWidth: 200,
      canvasHeight: 200,
      headPivot: [100, 100],
      eyeLCenter: [120, 80],
      eyeRCenter: [80, 80],
      mouthCenter: [100, 120],
      parts: [
        {
          id: 'body_inner',
          group: 'body',
          zIndex: 0,
          pivot: [100, 100],
          meshCols: 1,
          meshRows: 1,
          src: './body.png',
          bounds: { x: 50, y: 50, w: 100, h: 120 },
          visible: true,
          opacity: 1,
        },
      ],
    },
    'subdiv-pack'
  );

  const cols = 2;
  const rows = 3;
  const vertCount = (cols + 1) * (rows + 1);
  const uList = [0, 0.4, 1];
  const vList = [0, 0.2, 0.7, 1];
  const uvs = new Float32Array(vertCount * 2);
  const restPos = new Float32Array(vertCount * 2);
  let k = 0;
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      uvs[k] = uList[c];
      uvs[k + 1] = vList[r];
      restPos[k] = 50 + uList[c] * 100;
      restPos[k + 1] = 50 + vList[r] * 120;
      k += 2;
    }
  }

  const samplePose = (params) => {
    const pos = new Float32Array(restPos);
    const dx = params.ParamBreath * 4;
    for (let i = 0; i < pos.length; i += 2) pos[i] += dx;
    return new Map([['body_inner', { positions: pos, opacity: 1, uvs, cols, rows }]]);
  };

  const puppet = buildInochi2DPuppet({ manifest, characterName: 'SubdivTest', samplePose });
  const parts = collectParts(puppet.nodes);
  assert.equal(parts[0].mesh.verts.length, 24);
  assert.equal(parts[0].mesh.uvs.length, 24);
  assert.equal(parts[0].mesh.indices.length, 36);
  assert.equal(parts[0].mesh.uvs[2], 0.4);
  assert.equal(parts[0].mesh.uvs[7], 0.2);

  const breath = puppet.param.find((p) => p.name === 'Breath');
  assert.ok(breath);
  const deform = breath.bindings.find((b) => b.param_name === 'deform');
  assert.ok(deform);
  assert.equal(deform.values[0][0].length, 12);
  assert.equal(deform.values[2][0].length, 12);
});

test('buildInochi2DPuppet factors Head:: Roll and Body:: Roll into hierarchical transform.r.z bindings', async () => {
  const { parseRigManifest } = await import('../src/characters/parseRig.ts');
  const { buildInochi2DPuppet } = await import('../src/export/inochi2dExport.ts');

  const manifest = parseRigManifest(
    {
      schema: 2,
      modelName: 'HierarchyRollTest',
      canvasWidth: 200,
      canvasHeight: 200,
      headPivot: [100, 80],
      eyeLCenter: [115, 65],
      eyeRCenter: [85, 65],
      mouthCenter: [100, 95],
      parts: [
        {
          id: 'body_inner',
          group: 'body',
          zIndex: 0,
          pivot: [100, 140],
          meshCols: 1,
          meshRows: 1,
          src: './body.png',
          bounds: { x: 70, y: 100, w: 60, h: 80 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'face_base',
          group: 'head',
          zIndex: 1,
          pivot: [100, 80],
          meshCols: 1,
          meshRows: 1,
          src: './face.png',
          bounds: { x: 75, y: 50, w: 50, h: 50 },
          visible: true,
          opacity: 1,
        },
      ],
    },
    'roll-pack'
  );

  const restBody = new Float32Array([70, 100, 130, 100, 70, 180, 130, 180]);
  const restFace = new Float32Array([75, 50, 125, 50, 75, 100, 125, 100]);
  const rot = (src, cx, cy, rad) => {
    const out = new Float32Array(src.length);
    const c = Math.cos(rad), s = Math.sin(rad);
    for (let i = 0; i < src.length; i += 2) {
      const dx = src[i] - cx, dy = src[i + 1] - cy;
      out[i] = cx + dx * c - dy * s;
      out[i + 1] = cy + dx * s + dy * c;
    }
    return out;
  };

  const samplePose = (params) => {
    const hRad = (params.ParamAngleZ * Math.PI) / 180;
    const bRad = (params.ParamBodyAngleZ * Math.PI) / 180;
    let face = rot(restFace, 100, 80, hRad);
    let body = new Float32Array(restBody);
    if (Math.abs(bRad) > 1e-6) {
      face = rot(face, 100, 176, bRad);
      body = rot(body, 100, 176, bRad);
    }
    return new Map([
      ['body_inner', { positions: body, opacity: 1 }],
      ['face_base', { positions: face, opacity: 1 }],
    ]);
  };

  const puppet = buildInochi2DPuppet({ manifest, characterName: 'HierarchyRollTest', samplePose });
  const bodyNode = puppet.nodes.children.find((n) => n.name === 'Body');
  const headNode = bodyNode?.children?.find((n) => n.name === 'Head');
  assert.ok(bodyNode && headNode);
  assert.equal(bodyNode.uuid, 10);
  assert.equal(headNode.uuid, 11);

  const headRoll = puppet.param.find((p) => p.name === 'Head:: Roll');
  assert.ok(headRoll);
  const headRz = headRoll.bindings.find((b) => b.node === 11 && b.param_name === 'transform.r.z');
  assert.ok(headRz);
  assert.ok(Math.abs(headRz.values[4][0] - Math.PI / 6) < 0.001);
  assert.equal(headRoll.bindings.some((b) => b.node === 101 && b.param_name === 'deform'), false);

  const bodyRoll = puppet.param.find((p) => p.name === 'Body:: Roll');
  assert.ok(bodyRoll);
  const bodyRz = bodyRoll.bindings.find((b) => b.node === 10 && b.param_name === 'transform.r.z');
  assert.ok(bodyRz);
  assert.ok(Math.abs(bodyRz.values[4][0] - (12 * Math.PI) / 180) < 0.001);
  assert.equal(bodyRoll.bindings.some((b) => b.param_name === 'deform'), false);
});

test('buildInochi2DPuppet emits SimplePhysics nodes for active physics params', async () => {
  const { parseRigManifest } = await import('../src/characters/parseRig.ts');
  const { buildInochi2DPuppet } = await import('../src/export/inochi2dExport.ts');

  const manifest = parseRigManifest(
    {
      schema: 2,
      modelName: 'PhysicsTest',
      canvasWidth: 200,
      canvasHeight: 200,
      headPivot: [100, 80],
      eyeLCenter: [115, 65],
      eyeRCenter: [85, 65],
      mouthCenter: [100, 95],
      parts: [
        {
          id: 'back_hair',
          group: 'hair',
          zIndex: 0,
          pivot: [100, 80],
          meshCols: 1,
          meshRows: 1,
          src: './hair.png',
          bounds: { x: 70, y: 50, w: 60, h: 100 },
          visible: true,
          opacity: 1,
        },
      ],
    },
    'phys-pack'
  );
  const rest = new Float32Array([70, 50, 130, 50, 70, 150, 130, 150]);
  const samplePose = (params) => {
    const pos = new Float32Array(rest);
    pos[4] += params.ParamHairBack2 * 10;
    pos[6] += params.ParamHairBack2 * 10;
    return new Map([['back_hair', { positions: pos, opacity: 1 }]]);
  };
  const puppet = buildInochi2DPuppet({ manifest, characterName: 'PhysicsTest', samplePose });
  const headNode = puppet.nodes.children[0].children.find((n) => n.name === 'Head');
  const physNodes = headNode.children.filter((n) => n.type === 'SimplePhysics');
  assert.equal(physNodes.length, 1);
  assert.equal(physNodes[0].model_type, 'Pendulum');
  assert.equal(physNodes[0].map_mode, 'XY');
  const targetParam = puppet.param.find((p) => p.uuid === physNodes[0].param);
  assert.equal(targetParam?.name, 'Physics:: Back Hair Tip');
});

test('buildInochi2DPuppet keeps mouth_tongue_out unmasked and uses tongue axis points', async () => {
  const { buildInochi2DPuppet } = await import('../src/export/inochi2dExport.ts');
  const { parseRigManifest } = await import('../src/characters/parseRig.ts');
  const manifest = parseRigManifest(
    {
      schema: 2,
      modelName: 'TongueTest',
      canvasWidth: 200,
      canvasHeight: 200,
      headPivot: [100, 100],
      eyeLCenter: [115, 85],
      eyeRCenter: [85, 85],
      mouthCenter: [100, 120],
      parts: [
        {
          id: 'mouth_cavity',
          name: 'Cavity',
          group: 'face',
          zIndex: 0,
          pivot: [100, 120],
          meshCols: 1,
          meshRows: 1,
          src: './cavity.png',
          bounds: { x: 90, y: 115, w: 20, h: 10 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'mouth_tongue_out',
          name: 'Tongue Out',
          group: 'face',
          zIndex: 1,
          pivot: [100, 122],
          meshCols: 1,
          meshRows: 1,
          src: './tongue_out.png',
          bounds: { x: 92, y: 118, w: 16, h: 12 },
          visible: true,
          opacity: 1,
          clipBy: 'mouth_cavity',
        },
      ],
    },
    'tongue-pack'
  );
  const puppet = buildInochi2DPuppet({ manifest, characterName: 'TongueTest' });
  const faceGroup = puppet.nodes.children[0].children
    .find((n) => n.name === 'Head')
    .children.find((n) => n.name === 'Face');
  const tongueNode = faceGroup.children.find((n) => n.name === 'mouth_tongue_out');
  assert.equal(tongueNode.masks, undefined);
  const tongueParam = puppet.param.find((p) => p.name === 'Mouth:: Tongue Out');
  assert.deepEqual(tongueParam?.axis_points[0], [0, 0.08, 0.28, 0.65, 1]);
});
