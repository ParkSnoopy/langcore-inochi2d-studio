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
import { ByteWriter, crc32 } from './binary.ts';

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

export interface PoseSampleEntry {
  positions: Float32Array;
  opacity: number;
  uvs?: Float32Array;
  cols?: number;
  rows?: number;
}

export type PoseSampler = (params: ParamValues) => Map<string, PoseSampleEntry>;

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
  type: 'Node' | 'Part' | 'SimplePhysics';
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

interface InochiSimplePhysicsNode extends InochiNode {
  type: 'SimplePhysics';
  param: number;
  model_type: 'Pendulum' | 'SpringPendulum';
  map_mode: 'AngleLength' | 'LengthAngle' | 'XY' | 'YX';
  gravity: number;
  length: number;
  frequency: number;
  angle_damping: number;
  length_damping: number;
  output_scale: [number, number];
  local_only: boolean;
}

interface InochiPartNode extends InochiNode {
  type: 'Part';
  mesh: {
    verts: number[];
    uvs: number[];
    indices: number[];
    origin: [number, number];
  };
  textures: number[];
  blend_mode: 'Normal';
  tint: [number, number, number];
  screenTint: [number, number, number];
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
  param_name: 'opacity' | 'transform.t.x' | 'transform.t.y' | 'transform.r.z';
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
    rights: null;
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
  restPositions: Float32Array,
  sampledUvs?: Float32Array,
  sampledCols?: number,
  sampledRows?: number
): InochiPartNode['mesh'] {
  const cols = sampledCols ?? part.meshCols;
  const rows = sampledRows ?? part.meshRows;
  const vertCount = (rows + 1) * (cols + 1);
  const verts = new Array<number>(vertCount * 2);
  const uvs = new Array<number>(vertCount * 2);
  const pivotX = part.pivot[0];
  const pivotY = part.pivot[1];
  const useSampledUvs = sampledUvs !== undefined && sampledUvs.length === vertCount * 2;

  let vi = 0;
  for (let r = 0; r <= rows; r++) {
    const v = round5(r / rows);
    for (let c = 0; c <= cols; c++) {
      verts[vi] = round2(restPositions[vi] - pivotX);
      verts[vi + 1] = round2(restPositions[vi + 1] - pivotY);
      uvs[vi] = useSampledUvs ? round5(sampledUvs[vi]) : round5(c / cols);
      uvs[vi + 1] = useSampledUvs ? round5(sampledUvs[vi + 1]) : v;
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

function fitRigid2D(
  restPos: Float32Array,
  posePos: Float32Array,
  pivotX: number,
  pivotY: number
): { tx: number; ty: number; rz: number } {
  const n = restPos.length / 2;
  if (n < 2) return { tx: 0, ty: 0, rz: 0 };
  let rmx = 0, rmy = 0, pmx = 0, pmy = 0;
  for (let v = 0; v < n; v++) {
    rmx += restPos[v * 2];
    rmy += restPos[v * 2 + 1];
    pmx += posePos[v * 2];
    pmy += posePos[v * 2 + 1];
  }
  rmx /= n; rmy /= n; pmx /= n; pmy /= n;
  let dot = 0, cross = 0;
  for (let v = 0; v < n; v++) {
    const rx = restPos[v * 2] - rmx;
    const ry = restPos[v * 2 + 1] - rmy;
    const px = posePos[v * 2] - pmx;
    const py = posePos[v * 2 + 1] - pmy;
    dot += rx * px + ry * py;
    cross += rx * py - ry * px;
  }
  const rz = dot * dot + cross * cross > 1e-6 ? Math.atan2(cross, dot) : 0;
  const c = Math.cos(rz);
  const s = Math.sin(rz);
  const dpx = rmx - pivotX;
  const dpy = rmy - pivotY;
  const tx = pmx - (pivotX + dpx * c - dpy * s);
  const ty = pmy - (pivotY + dpx * s + dpy * c);
  return { tx, ty, rz };
}

function build1DAxisPoints(def: ParamDefinition): number[] {
  if (def.id === 'ParamEyeLOpen' || def.id === 'ParamEyeROpen') {
    return [0, 0.35, 0.68, 0.8, 0.9, 1];
  }
  if (def.id === 'ParamMouthOpenY') {
    return [0, 0.06, 0.14, 0.25, 0.5, 0.75, 1];
  }
  if (def.id === 'ParamMouthTongueOut') {
    return [0, 0.08, 0.28, 0.65, 1];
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

const INOCHI_1D_OVERRIDES: Partial<
  Record<
    ParamId,
    {
      name: string;
      min: number;
      max: number;
      defaultValue: number;
      sampleMin: number;
      sampleMax: number;
      axisPoints?: number[];
    }
  >
> = {
  ParamAngleZ: {
    name: 'Head:: Roll',
    min: -1,
    max: 1,
    defaultValue: 0,
    sampleMin: -30,
    sampleMax: 30,
    axisPoints: [0, 0.25, 0.5, 0.75, 1],
  },
  ParamBodyAngleZ: {
    name: 'Body:: Roll',
    min: -1,
    max: 1,
    defaultValue: 0,
    sampleMin: -12,
    sampleMax: 12,
    axisPoints: [0, 0.25, 0.5, 0.75, 1],
  },
  ParamEyeLOpen: {
    name: 'Eye:: Left:: Blink',
    min: 0,
    max: 1,
    defaultValue: 0,
    sampleMin: 1,
    sampleMax: 0,
    axisPoints: [0, 0.35, 0.68, 0.8, 0.9, 1],
  },
  ParamEyeROpen: {
    name: 'Eye:: Right:: Blink',
    min: 0,
    max: 1,
    defaultValue: 0,
    sampleMin: 1,
    sampleMax: 0,
    axisPoints: [0, 0.35, 0.68, 0.8, 0.9, 1],
  },
  ParamMouthOpenY: {
    name: 'Mouth:: Shape',
    min: 0,
    max: 1,
    defaultValue: 0,
    sampleMin: 0,
    sampleMax: 1,
    axisPoints: [0, 0.06, 0.14, 0.25, 0.5, 0.75, 1],
  },
  ParamMouthForm: {
    name: 'Mouth:: Width',
    min: -1,
    max: 1,
    defaultValue: 0.25,
    sampleMin: -1,
    sampleMax: 1,
  },
  ParamBreath: { name: 'Breath', min: 0, max: 1, defaultValue: 0.5, sampleMin: 0, sampleMax: 1 },
};

interface ParamSpec {
  uuid: number;
  name: string;
  isVec2: boolean;
  min: [number, number];
  max: [number, number];
  defaults: [number, number];
  sampleMin: [number, number];
  sampleMax: [number, number];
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
    const isHeadTurn = pair.xId === 'ParamAngleX';
    specs.push({
      uuid: uuid++,
      name: pair.name,
      isVec2: true,
      min: [-1, -1],
      max: [1, 1],
      defaults: [0, 0],
      sampleMin: [xd.min, yd.min],
      sampleMax: [xd.max, yd.max],
      axisPoints: isHeadTurn
        ? [
            [0, 0.25, 0.5, 0.75, 1],
            [0, 0.25, 0.5, 0.75, 1],
          ]
        : [
            [0, 0.5, 1],
            [0, 0.5, 1],
          ],
      xId: xd.id,
      yId: yd.id,
    });
  }

  for (const def of PARAM_DEFINITIONS) {
    if (PAIRED_PARAM_IDS.has(def.id)) continue;
    const ov = INOCHI_1D_OVERRIDES[def.id];
    specs.push({
      uuid: uuid++,
      name: ov ? ov.name : `${PARAM_GROUP_LABELS[def.group]}:: ${def.label}`,
      isVec2: false,
      min: [ov ? ov.min : def.min, 0],
      max: [ov ? ov.max : def.max, 1],
      defaults: [ov ? ov.defaultValue : def.defaultValue, 0],
      sampleMin: [ov ? ov.sampleMin : def.min, 0],
      sampleMax: [ov ? ov.sampleMax : def.max, 1],
      axisPoints: [ov?.axisPoints ?? build1DAxisPoints(def), [0]],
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
  const bodyPivotX = halfW;
  const bodyPivotY = manifest.canvasHeight * 0.88;
  const headPivotX = manifest.headPivot[0];
  const headPivotY = manifest.headPivot[1];
  const neckY = manifest.neckPivot?.[1] ?? headPivotY;
  const isHeadPart = (part: Live2DPartMeta): boolean =>
    part.group === 'head' ||
    part.group === 'face' ||
    part.group === 'hair' ||
    (part.group === 'accessory' && part.pivot[1] < neckY);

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
    const parentX = isHeadPart(part) ? headPivotX : bodyPivotX;
    const parentY = isHeadPart(part) ? headPivotY : bodyPivotY;

    const node: InochiPartNode = {
      uuid,
      name: part.id,
      type: 'Part',
      enabled: part.visible !== false,
      zsort: -part.zIndex,
      transform: {
        trans: [round2(part.pivot[0] - parentX), round2(part.pivot[1] - parentY), 0],
        rot: [0, 0, 0],
        scale: [1, 1],
      },
      lockToRoot: false,
      mesh: buildPartMesh(part, restPos, sampled?.uvs, sampled?.cols, sampled?.rows),
      textures: [idx + 1],
      blend_mode: 'Normal',
      tint: [1, 1, 1],
      screenTint: [0, 0, 0],
      mask_threshold: 0.32,
      opacity: round4(restOpacity),
    };

    if (part.clipBy && !part.id.startsWith('mouth_tongue_out')) {
      const maskUuid = partUuids.get(part.clipBy);
      if (maskUuid !== undefined) {
        node.masks = [{ source: maskUuid, mode: 'Mask' }];
      }
    }
    return node;
  });

  const bodyDirectChildren: InochiNode[] = [];
  const headDirectChildren: InochiNode[] = [];
  const headSubGroups = new Map<Live2DPartMeta['group'], InochiPartNode[]>();
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!isHeadPart(part)) {
      bodyDirectChildren.push(partNodes[i]);
    } else if (part.group === 'head') {
      headDirectChildren.push(partNodes[i]);
    } else {
      let list = headSubGroups.get(part.group);
      if (!list) {
        list = [];
        headSubGroups.set(part.group, list);
      }
      list.push(partNodes[i]);
    }
  }
  for (const g of GROUP_NODES) {
    const children = headSubGroups.get(g.id);
    if (!children || children.length === 0) continue;
    headDirectChildren.push({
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
  if (headDirectChildren.length > 0) {
    bodyDirectChildren.push({
      uuid: 11,
      name: 'Head',
      type: 'Node',
      enabled: true,
      zsort: 0,
      transform: {
        trans: [round2(headPivotX - bodyPivotX), round2(headPivotY - bodyPivotY), 0],
        rot: [0, 0, 0],
        scale: [1, 1],
      },
      lockToRoot: false,
      children: headDirectChildren,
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
    children: [
      {
        uuid: 10,
        name: 'Body',
        type: 'Node',
        enabled: true,
        zsort: 0,
        transform: {
          trans: [round2(bodyPivotX - halfW), round2(bodyPivotY - halfH), 0],
          rot: [0, 0, 0],
          scale: [1, 1],
        },
        lockToRoot: false,
        children: bodyDirectChildren,
      },
    ],
  };

  const refHeadPart =
    parts.find((p) => p.id === 'face_base') ??
    parts.find((p) => isHeadPart(p) && (restPositionsByPart.get(p.id)?.length ?? 0) >= 8) ??
    null;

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
      const grid: Array<Array<Map<string, PoseSampleEntry>>> = [];

      for (let ix = 0; ix < xPts.length; ix++) {
        const row: Array<Map<string, PoseSampleEntry>> = [];
        const vx = spec.min[0] + xPts[ix] * (spec.max[0] - spec.min[0]);
        const svx = spec.sampleMin[0] + xPts[ix] * (spec.sampleMax[0] - spec.sampleMin[0]);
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
            const pose = { ...defaultParams, [spec.xId]: svx };
            if (spec.yId) {
              pose[spec.yId] = spec.sampleMin[1] + yPts[iy] * (spec.sampleMax[1] - spec.sampleMin[1]);
            }
            row.push(samplePose(pose));
          }
        }
        grid.push(row);
      }

      const bRzGrid: number[][] = [];
      const hTxGrid: number[][] = [];
      const hTyGrid: number[][] = [];
      const hRzGrid: number[][] = [];
      let maxBRz = 0, maxHTx = 0, maxHTy = 0, maxHRz = 0;
      const isBodyRoll = spec.xId === 'ParamBodyAngleZ';
      const isHeadRoll = spec.xId === 'ParamAngleZ';
      const isHeadYaw = spec.xId === 'ParamAngleX';
      const isHeadCarry = isHeadYaw || spec.xId === 'ParamBodyAngleX' || spec.xId === 'ParamBreath';
      const refRest = refHeadPart ? restPositionsByPart.get(refHeadPart.id) : null;

      for (let ix = 0; ix < xPts.length; ix++) {
        const bRzRow: number[] = [];
        const hTxRow: number[] = [];
        const hTyRow: number[] = [];
        const hRzRow: number[] = [];
        for (let iy = 0; iy < yPts.length; iy++) {
          let bRz = 0, hTx = 0, hTy = 0, hRz = 0;
          if (refHeadPart && refRest) {
            const refPose = grid[ix][iy].get(refHeadPart.id)?.positions;
            if (refPose && refPose.length === refRest.length) {
              if (isBodyRoll) {
                const fit = fitRigid2D(refRest, refPose, bodyPivotX, bodyPivotY);
                bRz = fit.rz;
                if (Math.abs(bRz) > maxBRz) maxBRz = Math.abs(bRz);
              } else if (isHeadRoll) {
                const fit = fitRigid2D(refRest, refPose, headPivotX, headPivotY);
                hTx = fit.tx;
                hTy = fit.ty;
                hRz = fit.rz;
                if (Math.abs(hTx) > maxHTx) maxHTx = Math.abs(hTx);
                if (Math.abs(hTy) > maxHTy) maxHTy = Math.abs(hTy);
                if (Math.abs(hRz) > maxHRz) maxHRz = Math.abs(hRz);
              } else if (isHeadCarry) {
                const n = refRest.length / 2;
                let sdx = 0, sdy = 0;
                for (let v = 0; v < n; v++) {
                  sdx += refPose[v * 2] - refRest[v * 2];
                  sdy += refPose[v * 2 + 1] - refRest[v * 2 + 1];
                }
                const carryScale = isHeadYaw ? 0.55 : 1;
                hTx = (sdx / n) * carryScale;
                hTy = (sdy / n) * carryScale;
                if (Math.abs(hTx) > maxHTx) maxHTx = Math.abs(hTx);
                if (Math.abs(hTy) > maxHTy) maxHTy = Math.abs(hTy);
              }
            }
          }
          bRzRow.push(bRz);
          hTxRow.push(hTx);
          hTyRow.push(hTy);
          hRzRow.push(hRz);
        }
        bRzGrid.push(bRzRow);
        hTxGrid.push(hTxRow);
        hTyGrid.push(hTyRow);
        hRzGrid.push(hRzRow);
      }

      const fullSet = xPts.map(() => yPts.map(() => true));
      if (maxBRz > 1e-4) {
        bindings.push({
          node: 10,
          param_name: 'transform.r.z',
          values: bRzGrid.map((r) => r.map((v) => round4(v))),
          isSet: fullSet,
          interpolate_mode: 'Linear',
        });
      }
      if (maxHRz > 1e-4) {
        bindings.push({
          node: 11,
          param_name: 'transform.r.z',
          values: hRzGrid.map((r) => r.map((v) => round4(v))),
          isSet: fullSet,
          interpolate_mode: 'Linear',
        });
      }
      if (maxHTx > 0.05) {
        bindings.push({
          node: 11,
          param_name: 'transform.t.x',
          values: hTxGrid.map((r) => r.map((v) => round2(v))),
          isSet: fullSet,
          interpolate_mode: 'Linear',
        });
      }
      if (maxHTy > 0.05) {
        bindings.push({
          node: 11,
          param_name: 'transform.t.y',
          values: hTyGrid.map((r) => r.map((v) => round2(v))),
          isSet: fullSet,
          interpolate_mode: 'Linear',
        });
      }

      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const partUuid = 100 + i;
        const headMounted = isHeadPart(part);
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
            const bRz = maxBRz > 1e-4 ? bRzGrid[ix][iy] : 0;
            const hTx = maxHTx > 0.05 ? hTxGrid[ix][iy] : 0;
            const hTy = maxHTy > 0.05 ? hTyGrid[ix][iy] : 0;
            const hRz = maxHRz > 1e-4 ? hRzGrid[ix][iy] : 0;
            const cb = Math.cos(-bRz);
            const sb = Math.sin(-bRz);
            const ch = Math.cos(-hRz);
            const sh = Math.sin(-hRz);
            const deltas = new Array<[number, number]>(vertCount);
            for (let v = 0; v < vertCount; v++) {
              const bx = posePos[v * 2] - bodyPivotX;
              const by = posePos[v * 2 + 1] - bodyPivotY;
              const pbx = bx * cb - by * sb;
              const pby = bx * sb + by * cb;
              let dx: number;
              let dy: number;
              if (headMounted) {
                const lx = pbx - (headPivotX - bodyPivotX) - hTx;
                const ly = pby - (headPivotY - bodyPivotY) - hTy;
                const phx = lx * ch - ly * sh;
                const phy = lx * sh + ly * ch;
                dx = round2(phx - (restPos[v * 2] - headPivotX));
                dy = round2(phy - (restPos[v * 2 + 1] - headPivotY));
              } else {
                dx = round2(pbx - (restPos[v * 2] - bodyPivotX));
                dy = round2(pby - (restPos[v * 2 + 1] - bodyPivotY));
              }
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
        if (swing > 0.01 && minOp < 0.05 && maxOp > 0.5) {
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
    const part = parts[i];
    const winner = bestOpacityBinding.get(part.id);
    if (winner) {
      const winnerParam = builtParams[winner.paramIndex];
      winnerParam.bindings.push(winner.binding);
      partNodes[i].opacity = round4(part.opacity);
    } else if (samplePose && (restOpacityByPart.get(part.id) ?? part.opacity) < 0.01) {
      partNodes[i].enabled = false;
      partNodes[i].opacity = 0;
    }
  }

  const finalParams = samplePose
    ? builtParams.filter((p) => p.bindings.length > 0)
    : builtParams;

  if (samplePose) {
    const paramUuidByXId = new Map<ParamId, number>();
    for (let i = 0; i < specs.length; i++) {
      if (builtParams[i].bindings.length > 0) paramUuidByXId.set(specs[i].xId, specs[i].uuid);
    }
    const physicsDefs: ReadonlyArray<{
      xId: ParamId;
      name: string;
      parent: 'head' | 'body';
      offset: [number, number];
      model_type: 'Pendulum' | 'SpringPendulum';
      map_mode: 'XY' | 'YX';
      length: number;
      frequency: number;
      angle_damping: number;
      length_damping: number;
      output_scale: [number, number];
    }> = [
      { xId: 'ParamHairFront', name: 'Physics:: Bangs', parent: 'head', offset: [0, -140], model_type: 'Pendulum', map_mode: 'XY', length: 70, frequency: 1, angle_damping: 0.78, length_damping: 0.78, output_scale: [1.0, 0] },
      { xId: 'ParamHairSide1', name: 'Physics:: Side Hair Mid', parent: 'head', offset: [0, -100], model_type: 'Pendulum', map_mode: 'XY', length: 90, frequency: 1, angle_damping: 0.72, length_damping: 0.72, output_scale: [1.1, 0] },
      { xId: 'ParamHairSide2', name: 'Physics:: Side Hair Tip', parent: 'head', offset: [0, -80], model_type: 'Pendulum', map_mode: 'XY', length: 120, frequency: 1, angle_damping: 0.66, length_damping: 0.66, output_scale: [1.3, 0] },
      { xId: 'ParamHairBack1', name: 'Physics:: Back Hair Mid', parent: 'head', offset: [0, -110], model_type: 'Pendulum', map_mode: 'XY', length: 105, frequency: 1, angle_damping: 0.74, length_damping: 0.74, output_scale: [1.1, 0] },
      { xId: 'ParamHairBack2', name: 'Physics:: Back Hair Tip', parent: 'head', offset: [0, -80], model_type: 'Pendulum', map_mode: 'XY', length: 135, frequency: 1, angle_damping: 0.68, length_damping: 0.68, output_scale: [1.35, 0] },
      { xId: 'ParamAhoge', name: 'Physics:: Ahoge', parent: 'head', offset: [0, -170], model_type: 'Pendulum', map_mode: 'XY', length: 55, frequency: 1, angle_damping: 0.58, length_damping: 0.6, output_scale: [1.4, 0] },
      { xId: 'ParamCatEarBounce', name: 'Physics:: Cat Ear', parent: 'head', offset: [0, -150], model_type: 'SpringPendulum', map_mode: 'YX', length: 55, frequency: 2.8, angle_damping: 0.65, length_damping: 0.65, output_scale: [-1.0, 0] },
      { xId: 'ParamEyeJellyX', name: 'Physics:: Eye Jelly X', parent: 'head', offset: [0, -60], model_type: 'SpringPendulum', map_mode: 'XY', length: 50, frequency: 3.0, angle_damping: 0.62, length_damping: 0.65, output_scale: [0.9, 0] },
      { xId: 'ParamEyeJellyY', name: 'Physics:: Eye Jelly Y', parent: 'head', offset: [0, -60], model_type: 'SpringPendulum', map_mode: 'YX', length: 50, frequency: 3.0, angle_damping: 0.62, length_damping: 0.65, output_scale: [-0.9, 0] },
      { xId: 'ParamLashWiggle', name: 'Physics:: Lash Wiggle', parent: 'head', offset: [0, -65], model_type: 'SpringPendulum', map_mode: 'YX', length: 45, frequency: 3.2, angle_damping: 0.68, length_damping: 0.7, output_scale: [-0.8, 0] },
      { xId: 'ParamSkirtSway', name: 'Physics:: Skirt', parent: 'body', offset: [0, -260], model_type: 'Pendulum', map_mode: 'XY', length: 130, frequency: 1, angle_damping: 0.72, length_damping: 0.72, output_scale: [1.2, 0] },
      { xId: 'ParamRibbonSway', name: 'Physics:: Ribbon', parent: 'body', offset: [0, -320], model_type: 'Pendulum', map_mode: 'XY', length: 110, frequency: 1, angle_damping: 0.64, length_damping: 0.64, output_scale: [1.3, 0] },
      { xId: 'ParamTailSway', name: 'Physics:: Tail', parent: 'body', offset: [0, -220], model_type: 'Pendulum', map_mode: 'XY', length: 140, frequency: 1, angle_damping: 0.62, length_damping: 0.62, output_scale: [1.3, 0] },
      { xId: 'ParamBustX', name: 'Physics:: Bust Sway', parent: 'body', offset: [0, -520], model_type: 'SpringPendulum', map_mode: 'XY', length: 55, frequency: 2.6, angle_damping: 0.62, length_damping: 0.65, output_scale: [1.1, 0] },
      { xId: 'ParamBustY', name: 'Physics:: Bust Bounce', parent: 'body', offset: [0, -520], model_type: 'SpringPendulum', map_mode: 'YX', length: 55, frequency: 2.6, angle_damping: 0.62, length_damping: 0.65, output_scale: [-1.1, 0] },
    ];
    let physUuid = 5000;
    for (const def of physicsDefs) {
      const paramUuid = paramUuidByXId.get(def.xId);
      if (paramUuid === undefined) continue;
      const physNode: InochiSimplePhysicsNode = {
        uuid: physUuid++,
        name: def.name,
        type: 'SimplePhysics',
        enabled: true,
        zsort: 0,
        transform: { trans: [def.offset[0], def.offset[1], 0], rot: [0, 0, 0], scale: [1, 1] },
        lockToRoot: false,
        param: paramUuid,
        model_type: def.model_type,
        map_mode: def.map_mode,
        gravity: 1,
        length: def.length,
        frequency: def.frequency,
        angle_damping: def.angle_damping,
        length_damping: def.length_damping,
        output_scale: def.output_scale,
        local_only: false,
      };
      if (def.parent === 'head' && headDirectChildren.length > 0) {
        headDirectChildren.push(physNode);
      } else {
        bodyDirectChildren.push(physNode);
      }
    }
  }

  return {
    meta: {
      name: characterName,
      version: INOCHI_VERSION,
      rigger: 'Studio',
      artist: '',
      rights: null,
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

export function premultiplyRgba(rgba: Uint8Array): Uint8Array {
  const out = new Uint8Array(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0) continue;
    if (a === 255) {
      out[i] = rgba[i];
      out[i + 1] = rgba[i + 1];
      out[i + 2] = rgba[i + 2];
      out[i + 3] = 255;
    } else {
      out[i] = Math.round((rgba[i] * a) / 255);
      out[i + 1] = Math.round((rgba[i + 1] * a) / 255);
      out[i + 2] = Math.round((rgba[i + 2] * a) / 255);
      out[i + 3] = a;
    }
  }
  return out;
}

function writePngChunk(w: ByteWriter, type: string, data: Uint8Array): void {
  const payload = new Uint8Array(4 + data.length);
  for (let i = 0; i < 4; i++) payload[i] = type.charCodeAt(i) & 0xff;
  payload.set(data, 4);
  w.u32(data.length);
  w.bytes(payload);
  w.u32(crc32(payload));
}

export async function encodePngRgba(
  width: number,
  height: number,
  rgba: Uint8Array
): Promise<Uint8Array> {
  const stride = width * 4;
  const raw = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + stride)] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (1 + stride) + 1);
  }
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const [idatBuf] = await Promise.all([
    new Response(cs.readable).arrayBuffer(),
    writer.write(raw).then(() => writer.close()),
  ]);
  const idat = new Uint8Array(idatBuf);

  const ihdr = new ByteWriter(13);
  ihdr.u32(width);
  ihdr.u32(height);
  ihdr.u8(8);
  ihdr.u8(6);
  ihdr.u8(0);
  ihdr.u8(0);
  ihdr.u8(0);

  const png = new ByteWriter(64 + idat.length);
  png.bytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  writePngChunk(png, 'IHDR', ihdr.finish());
  writePngChunk(png, 'IDAT', idat);
  writePngChunk(png, 'IEND', new Uint8Array(0));
  return png.finish();
}

async function premultiplyPngBytes(rawPng: Uint8Array): Promise<Uint8Array> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return rawPng;
  }
  const blob = new Blob([rawPng.slice().buffer], { type: 'image/png' });
  const bitmap = await createImageBitmap(blob, {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  const width = bitmap.width;
  const height = bitmap.height;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    bitmap.close();
    throw new Error('2D canvas is unavailable');
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const data = ctx.getImageData(0, 0, width, height).data;
  const premul = premultiplyRgba(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return encodePngRgba(width, height, premul);
}

export async function exportInochi2DPuppet(
  input: Inochi2DExportInput
): Promise<Inochi2DExportResult> {
  const { manifest, characterName, samplePose, onProgress } = input;
  const parts = [...manifest.parts].sort((a, b) => a.zIndex - b.zIndex);
  if (parts.length === 0) throw new Error('This rig has no parts to export');

  const dummyTransparent = await encodePngRgba(1, 1, new Uint8Array(4));
  let done = 0;
  const partTextures = await Promise.all(
    parts.map(async (part) => {
      const tex = await premultiplyPngBytes(await fetchPngBytes(part.src));
      onProgress?.(++done / parts.length);
      return tex;
    })
  );
  const textures: Uint8Array[] = [dummyTransparent, ...partTextures];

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
