import type { Locale } from '../i18n/translations';
import {
  createDefaultParams,
  PARAM_DEFINITIONS,
  type Live2DPartMeta,
  type ParamDefinition,
  type ParamGroupId,
  type ParamId,
  type ParamValues,
  type RigManifest,
} from '../types/live2d.ts';
import { ByteWriter } from './binary.ts';

export const INOCHI_VERSION = 'v0.8.7';
export const NO_TEXTURE = 4294967295;
export const NO_THUMBNAIL = 4294967295;
export const IN_TEX_PNG = 0;

export type Inochi2DFormat = 'inx' | 'inp';

export const INOCHI2D_EXPORT_COPY: Record<
  Locale,
  {
    buttonInx: string;
    buttonInp: string;
    titleInx: string;
    titleInp: string;
    working: (format: Inochi2DFormat) => string;
    failed: string;
    done: (format: Inochi2DFormat, parts: number, params: number) => string;
    paletteKeywords: string;
  }
> = {
  'zh-CN': {
    buttonInx: '.inx',
    buttonInp: '.inp',
    titleInx: '导出 Inochi2D 编辑器工程 (.inx)',
    titleInp: '导出 Inochi2D 运行时模型 (.inp)',
    working: (format) => `正在导出 .${format}…`,
    failed: '导出失败',
    done: (format, parts, params) => `已导出 .${format}（${parts} 个部件，${params} 个参数）`,
    paletteKeywords: 'export inochi2d inp inx puppet model 导出 人偶 模型',
  },
  'zh-TW': {
    buttonInx: '.inx',
    buttonInp: '.inp',
    titleInx: '匯出 Inochi2D 編輯器專案 (.inx)',
    titleInp: '匯出 Inochi2D 執行期模型 (.inp)',
    working: (format) => `正在匯出 .${format}…`,
    failed: '匯出失敗',
    done: (format, parts, params) => `已匯出 .${format}（${parts} 個部件，${params} 個參數）`,
    paletteKeywords: 'export inochi2d inp inx puppet model 匯出 人偶 模型',
  },
  en: {
    buttonInx: '.inx',
    buttonInp: '.inp',
    titleInx: 'Export Inochi2D Creator project (.inx)',
    titleInp: 'Export Inochi2D Session puppet (.inp)',
    working: (format) => `Exporting .${format}…`,
    failed: 'Export failed',
    done: (format, parts, params) => `Exported .${format} (${parts} parts, ${params} params)`,
    paletteKeywords: 'export inochi2d inp inx puppet model',
  },
  ja: {
    buttonInx: '.inx',
    buttonInp: '.inp',
    titleInx: 'Inochi2D Creator プロジェクト (.inx) を出力',
    titleInp: 'Inochi2D パペット (.inp) を出力',
    working: (format) => `.${format} を出力中…`,
    failed: '出力に失敗しました',
    done: (format, parts, params) => `.${format} を出力（${parts} パーツ / ${params} パラメータ）`,
    paletteKeywords: 'export inochi2d inp inx puppet model 出力 パペット',
  },
  ko: {
    buttonInx: '.inx',
    buttonInp: '.inp',
    titleInx: 'Inochi2D 에디터 프로젝트 (.inx) 내보내기',
    titleInp: 'Inochi2D 퍼펫 (.inp) 내보내기',
    working: (format) => `.${format} 내보내는 중…`,
    failed: '내보내기 실패',
    done: (format, parts, params) => `.${format} 내보내기 완료 (${parts}개 파츠, ${params}개 파라미터)`,
    paletteKeywords: 'export inochi2d inp inx puppet model 내보내기 퍼펫 모델',
  },
};

export type PoseSampler = (
  params: ParamValues
) => Map<string, { positions: Float32Array; opacity: number }>;

export interface Inochi2DPuppetInput {
  manifest: RigManifest;
  characterName: string;
  samplePose?: PoseSampler;
}

export interface Inochi2DExportInput extends Inochi2DPuppetInput {
  format?: Inochi2DFormat;
  onProgress?: (fraction: number) => void;
}

export interface Inochi2DExportResult {
  blob: Blob;
  filename: string;
  partCount: number;
  paramCount: number;
}

interface InochiNode {
  uuid: number;
  name: string;
  type: 'Node' | 'Part';
  enabled: boolean;
  zsort: number;
  transform: {
    trans: [number, number, number];
    rot: [number, number, number];
    scale: [number, number];
  };
  lockToRoot: boolean;
  children?: InochiNode[];
}

interface InochiPartNode extends InochiNode {
  type: 'Part';
  mesh: {
    verts: number[];
    uvs: number[];
    indices: number[];
    origin: [number, number];
  };
  textures: [number, number, number];
  blend_mode: 'Normal';
  tint: [number, number, number];
  screenTint: [number, number, number];
  emissionStrength: number;
  masks?: Array<{ source: number; mode: 'Mask' }>;
  mask_threshold: number;
  opacity: number;
}

interface InochiDeformBinding {
  node: number;
  param_name: 'deform';
  values: [number, number][][][];
  isSet: boolean[][];
  interpolate_mode: 'Linear';
}

interface InochiValueBinding {
  node: number;
  param_name: 'opacity';
  values: number[][];
  isSet: boolean[][];
  interpolate_mode: 'Linear';
}

type InochiBinding = InochiDeformBinding | InochiValueBinding;

export interface InochiParam {
  uuid: number;
  name: string;
  is_vec2: boolean;
  min: [number, number];
  max: [number, number];
  defaults: [number, number];
  axis_points: [number[], number[]];
  merge_mode: 'Additive';
  bindings: InochiBinding[];
}

export interface InochiPuppet {
  meta: {
    name: string;
    version: string;
    rigger: string;
    artist: string;
    copyright: string;
    licenseURL: string;
    contact: string;
    reference: string;
    thumbnailId: number;
    preservePixels: boolean;
  };
  physics: {
    pixelsPerMeter: number;
    gravity: number;
  };
  nodes: InochiNode;
  param: InochiParam[];
  automation: never[];
  animations: Record<string, never>;
}

const GROUP_NODES: ReadonlyArray<{ id: Live2DPartMeta['group']; uuid: number; name: string }> = [
  { id: 'body', uuid: 10, name: 'Body' },
  { id: 'head', uuid: 11, name: 'Head' },
  { id: 'face', uuid: 12, name: 'Face' },
  { id: 'hair', uuid: 13, name: 'Hair' },
  { id: 'accessory', uuid: 14, name: 'Accessory' },
];

const PARAM_GROUP_LABELS: Record<ParamGroupId, string> = {
  head: 'Head',
  eyes: 'Eyes',
  brows: 'Brows',
  mouth: 'Mouth',
  body: 'Body',
  physics: 'Physics',
};

const VEC2_PAIRS: ReadonlyArray<{
  name: string;
  xId: ParamId;
  yId: ParamId;
}> = [
  { name: 'Head:: Yaw-Pitch', xId: 'ParamAngleX', yId: 'ParamAngleY' },
  { name: 'Eye:: Gaze', xId: 'ParamEyeBallX', yId: 'ParamEyeBallY' },
  { name: 'Body:: Yaw-Pitch', xId: 'ParamBodyAngleX', yId: 'ParamBodyAngleY' },
];

const PAIRED_PARAM_IDS = new Set<ParamId>(VEC2_PAIRS.flatMap((p) => [p.xId, p.yId]));

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function round5(v: number): number {
  return Math.round(v * 100000) / 100000;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function safeFileStem(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'character';
}

function buildGridPositions(part: Live2DPartMeta): Float32Array {
  const cols = part.meshCols;
  const rows = part.meshRows;
  const out = new Float32Array((rows + 1) * (cols + 1) * 2);
  let i = 0;
  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    const py = part.bounds.y + v * part.bounds.h;
    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      out[i++] = part.bounds.x + u * part.bounds.w;
      out[i++] = py;
    }
  }
  return out;
}

function buildPartMesh(
  part: Live2DPartMeta,
  restPositions: Float32Array
): InochiPartNode['mesh'] {
  const cols = part.meshCols;
  const rows = part.meshRows;
  const vertCount = (rows + 1) * (cols + 1);
  const verts = new Array<number>(vertCount * 2);
  const uvs = new Array<number>(vertCount * 2);
  const pivotX = part.pivot[0];
  const pivotY = part.pivot[1];

  let vi = 0;
  for (let r = 0; r <= rows; r++) {
    const v = round5(r / rows);
    for (let c = 0; c <= cols; c++) {
      verts[vi] = round2(restPositions[vi] - pivotX);
      verts[vi + 1] = round2(restPositions[vi + 1] - pivotY);
      uvs[vi] = round5(c / cols);
      uvs[vi + 1] = v;
      vi += 2;
    }
  }

  const indices = new Array<number>(rows * cols * 6);
  let ii = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const tl = r * (cols + 1) + c;
      const tr = tl + 1;
      const bl = tl + (cols + 1);
      const br = bl + 1;
      indices[ii++] = tl;
      indices[ii++] = bl;
      indices[ii++] = tr;
      indices[ii++] = tr;
      indices[ii++] = bl;
      indices[ii++] = br;
    }
  }

  return { verts, uvs, indices, origin: [0, 0] };
}

function build1DAxisPoints(def: ParamDefinition): number[] {
  if (def.id === 'ParamEyeLOpen' || def.id === 'ParamEyeROpen') {
    return [0, 0.256, 0.8, 1];
  }
  if (def.id === 'ParamMouthOpenY') {
    return [0, 0.22, 0.6, 1];
  }
  if (def.id === 'ParamMouthPucker' || def.id === 'ParamMouthFunnel') {
    return [0, 0.3, 0.8, 1];
  }
  if (def.defaultValue <= def.min || def.defaultValue >= def.max) {
    return [0, 1];
  }
  const mid = round4((def.defaultValue - def.min) / (def.max - def.min));
  return [0, mid, 1];
}

interface ParamSpec {
  uuid: number;
  name: string;
  isVec2: boolean;
  min: [number, number];
  max: [number, number];
  defaults: [number, number];
  axisPoints: [number[], number[]];
  xId: ParamId;
  yId: ParamId | null;
}

function buildParamSpecs(): ParamSpec[] {
  const byId = new Map<ParamId, ParamDefinition>(PARAM_DEFINITIONS.map((d) => [d.id, d]));
  const specs: ParamSpec[] = [];
  let uuid = 10000;

  for (const pair of VEC2_PAIRS) {
    const xd = byId.get(pair.xId);
    const yd = byId.get(pair.yId);
    if (!xd || !yd) continue;
    specs.push({
      uuid: uuid++,
      name: pair.name,
      isVec2: true,
      min: [xd.min, yd.min],
      max: [xd.max, yd.max],
      defaults: [xd.defaultValue, yd.defaultValue],
      axisPoints: [
        [0, 0.5, 1],
        [0, 0.5, 1],
      ],
      xId: xd.id,
      yId: yd.id,
    });
  }

  for (const def of PARAM_DEFINITIONS) {
    if (PAIRED_PARAM_IDS.has(def.id)) continue;
    specs.push({
      uuid: uuid++,
      name: `${PARAM_GROUP_LABELS[def.group]}:: ${def.label}`,
      isVec2: false,
      min: [def.min, 0],
      max: [def.max, 1],
      defaults: [def.defaultValue, 0],
      axisPoints: [build1DAxisPoints(def), [0]],
      xId: def.id,
      yId: null,
    });
  }

  return specs;
}

/** Builds an Inochi2D v0.8.7 puppet JSON structure from a studio RigManifest. */
export function buildInochi2DPuppet(input: Inochi2DPuppetInput): InochiPuppet {
  const { manifest, characterName, samplePose } = input;
  const parts = [...manifest.parts].sort((a, b) => a.zIndex - b.zIndex);
  if (parts.length === 0) throw new Error('This rig has no parts to export');

  const defaultParams = createDefaultParams();
  const restSample = samplePose ? samplePose(defaultParams) : null;
  const halfW = manifest.canvasWidth * 0.5;
  const halfH = manifest.canvasHeight * 0.5;

  const partUuids = new Map<string, number>();
  parts.forEach((p, idx) => partUuids.set(p.id, 100 + idx));

  const restPositionsByPart = new Map<string, Float32Array>();
  const restOpacityByPart = new Map<string, number>();
  const partNodes: InochiPartNode[] = parts.map((part, idx) => {
    const uuid = 100 + idx;
    const sampled = restSample?.get(part.id);
    const restPos = sampled?.positions ?? buildGridPositions(part);
    const restOpacity = sampled?.opacity ?? part.opacity;
    restPositionsByPart.set(part.id, restPos);
    restOpacityByPart.set(part.id, restOpacity);

    const node: InochiPartNode = {
      uuid,
      name: part.id,
      type: 'Part',
      enabled: part.visible !== false,
      zsort: -part.zIndex,
      transform: {
        trans: [round2(part.pivot[0] - halfW), round2(part.pivot[1] - halfH), 0],
        rot: [0, 0, 0],
        scale: [1, 1],
      },
      lockToRoot: false,
      mesh: buildPartMesh(part, restPos),
      textures: [idx, NO_TEXTURE, NO_TEXTURE],
      blend_mode: 'Normal',
      tint: [1, 1, 1],
      screenTint: [0, 0, 0],
      emissionStrength: 1,
      mask_threshold: 0.32,
      opacity: round4(restOpacity),
    };

    if (part.clipBy) {
      const maskUuid = partUuids.get(part.clipBy);
      if (maskUuid !== undefined) {
        node.masks = [{ source: maskUuid, mode: 'Mask' }];
      }
    }
    return node;
  });

  const groupChildren = new Map<Live2DPartMeta['group'], InochiPartNode[]>();
  for (let i = 0; i < parts.length; i++) {
    const g = parts[i].group;
    let list = groupChildren.get(g);
    if (!list) {
      list = [];
      groupChildren.set(g, list);
    }
    list.push(partNodes[i]);
  }

  const rootChildren: InochiNode[] = [];
  for (const g of GROUP_NODES) {
    const children = groupChildren.get(g.id);
    if (!children || children.length === 0) continue;
    rootChildren.push({
      uuid: g.uuid,
      name: g.name,
      type: 'Node',
      enabled: true,
      zsort: 0,
      transform: { trans: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1] },
      lockToRoot: false,
      children,
    });
  }

  const rootNode: InochiNode = {
    uuid: 1,
    name: 'Root',
    type: 'Node',
    enabled: true,
    zsort: 0,
    transform: { trans: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1] },
    lockToRoot: false,
    children: rootChildren,
  };

  const specs = buildParamSpecs();
  const bestOpacityBinding = new Map<
    string,
    { paramIndex: number; swing: number; binding: InochiValueBinding }
  >();
  const builtParams: InochiParam[] = [];

  for (let pIdx = 0; pIdx < specs.length; pIdx++) {
    const spec = specs[pIdx];
    const bindings: InochiBinding[] = [];

    if (samplePose && restSample) {
      const xPts = spec.axisPoints[0];
      const yPts = spec.axisPoints[1];
      const grid: Array<Array<Map<string, { positions: Float32Array; opacity: number }>>> = [];

      for (let ix = 0; ix < xPts.length; ix++) {
        const row: Array<Map<string, { positions: Float32Array; opacity: number }>> = [];
        const vx = spec.min[0] + xPts[ix] * (spec.max[0] - spec.min[0]);
        for (let iy = 0; iy < yPts.length; iy++) {
          const vy = spec.isVec2
            ? spec.min[1] + yPts[iy] * (spec.max[1] - spec.min[1])
            : spec.defaults[1];
          const isDefault =
            Math.abs(vx - spec.defaults[0]) < 1e-6 &&
            (!spec.isVec2 || Math.abs(vy - spec.defaults[1]) < 1e-6);
          if (isDefault) {
            row.push(restSample);
          } else {
            const pose = { ...defaultParams, [spec.xId]: vx };
            if (spec.yId) pose[spec.yId] = vy;
            row.push(samplePose(pose));
          }
        }
        grid.push(row);
      }

      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const partUuid = 100 + i;
        const restPos = restPositionsByPart.get(part.id)!;
        const vertCount = restPos.length / 2;
        const deformValues: [number, number][][][] = [];
        const deformSet: boolean[][] = [];
        let maxDeform = 0;

        const opacityValues: number[][] = [];
        const opacitySet: boolean[][] = [];
        let minOp = Infinity;
        let maxOp = -Infinity;
        const baseOp = part.opacity > 1e-4 ? part.opacity : 1;

        for (let ix = 0; ix < xPts.length; ix++) {
          const dRow: [number, number][][] = [];
          const dSetRow: boolean[] = [];
          const oRow: number[] = [];
          const oSetRow: boolean[] = [];
          for (let iy = 0; iy < yPts.length; iy++) {
            const sample = grid[ix][iy].get(part.id);
            const posePos = sample?.positions ?? restPos;
            const deltas = new Array<[number, number]>(vertCount);
            for (let v = 0; v < vertCount; v++) {
              const dx = round2(posePos[v * 2] - restPos[v * 2]);
              const dy = round2(posePos[v * 2 + 1] - restPos[v * 2 + 1]);
              const m = Math.max(Math.abs(dx), Math.abs(dy));
              if (m > maxDeform) maxDeform = m;
              deltas[v] = [dx, dy];
            }
            dRow.push(deltas);
            dSetRow.push(true);

            const op = sample?.opacity ?? part.opacity;
            if (op < minOp) minOp = op;
            if (op > maxOp) maxOp = op;
            oRow.push(round4(clamp(op / baseOp, 0, 1)));
            oSetRow.push(true);
          }
          deformValues.push(dRow);
          deformSet.push(dSetRow);
          opacityValues.push(oRow);
          opacitySet.push(oSetRow);
        }

        if (maxDeform >= 0.05) {
          bindings.push({
            node: partUuid,
            param_name: 'deform',
            values: deformValues,
            isSet: deformSet,
            interpolate_mode: 'Linear',
          });
        }

        const swing = maxOp - minOp;
        if (swing > 0.01) {
          const prev = bestOpacityBinding.get(part.id);
          if (!prev || swing > prev.swing) {
            bestOpacityBinding.set(part.id, {
              paramIndex: pIdx,
              swing,
              binding: {
                node: partUuid,
                param_name: 'opacity',
                values: opacityValues,
                isSet: opacitySet,
                interpolate_mode: 'Linear',
              },
            });
          }
        }
      }
    }

    builtParams.push({
      uuid: spec.uuid,
      name: spec.name,
      is_vec2: spec.isVec2,
      min: spec.min,
      max: spec.max,
      defaults: spec.defaults,
      axis_points: spec.axisPoints,
      merge_mode: 'Additive',
      bindings,
    });
  }

  for (let i = 0; i < parts.length; i++) {
    const winner = bestOpacityBinding.get(parts[i].id);
    if (winner) {
      builtParams[winner.paramIndex].bindings.push(winner.binding);
      partNodes[i].opacity = round4(parts[i].opacity);
    }
  }

  const finalParams = samplePose
    ? builtParams.filter((p) => p.bindings.length > 0)
    : builtParams;

  return {
    meta: {
      name: characterName,
      version: INOCHI_VERSION,
      rigger: 'Studio',
      artist: '',
      copyright: '',
      licenseURL: '',
      contact: '',
      reference: '',
      thumbnailId: NO_THUMBNAIL,
      preservePixels: false,
    },
    physics: {
      pixelsPerMeter: 1000,
      gravity: 9.8,
    },
    nodes: rootNode,
    param: finalParams,
    automation: [],
    animations: {},
  };
}

/** Encodes a puppet JSON payload and PNG texture buffers into an Inochi2D v0.8.7 .inp binary. */
export function writeInpBinary(puppet: object, pngTextures: readonly Uint8Array[]): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(puppet));
  const w = new ByteWriter(jsonBytes.length + 64);
  w.ascii('TRNSRTS');
  w.u8(0);
  w.u32(jsonBytes.length);
  w.bytes(jsonBytes);
  w.ascii('TEX_SECT');
  w.u32(pngTextures.length);
  for (const tex of pngTextures) {
    w.u32(tex.length);
    w.u8(IN_TEX_PNG);
    w.bytes(tex);
  }
  return w.finish();
}

function isPngSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

async function fetchPngBytes(src: string): Promise<Uint8Array> {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`Failed to load ${src} (HTTP ${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!isPngSignature(bytes)) {
    throw new Error(`Expected PNG texture at ${src}`);
  }
  return bytes;
}

export async function exportInochi2DPuppet(
  input: Inochi2DExportInput
): Promise<Inochi2DExportResult> {
  const { manifest, characterName, samplePose, onProgress } = input;
  const parts = [...manifest.parts].sort((a, b) => a.zIndex - b.zIndex);
  if (parts.length === 0) throw new Error('This rig has no parts to export');

  const textures: Uint8Array[] = [];
  for (let i = 0; i < parts.length; i++) {
    textures.push(await fetchPngBytes(parts[i].src));
    onProgress?.((i + 1) / parts.length);
  }

  const puppet = buildInochi2DPuppet({ manifest, characterName, samplePose });
  const bytes = writeInpBinary(puppet, textures);
  const stem = safeFileStem(manifest.packId);
  const copy = bytes.slice().buffer;

  const format: Inochi2DFormat = input.format ?? 'inx';
  return {
    blob: new Blob([copy], { type: 'application/octet-stream' }),
    filename: `${stem}.${format}`,
    partCount: parts.length,
    paramCount: puppet.param.length,
  };
}
