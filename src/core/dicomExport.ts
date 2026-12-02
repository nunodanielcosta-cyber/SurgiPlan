/**
 * Exportação DICOM para o hospital: Segmentation Storage (SEG) e RT Structure Set (RTSTRUCT),
 * ligados ao estudo original (mesmo StudyInstanceUID e FrameOfReferenceUID) quando a TAC veio em DICOM.
 * Codificação: Explicit VR Little Endian.
 */
import type { SeriesRefs } from './dicom';
import type { Vec3, Volume } from './volume';

// ---------------------------------------------------------------- escritor DICOM mínimo
type Value = string | number | number[] | Uint8Array | Item[] | undefined;
export type Item = [number, string, Value][];

const LONG_VR = new Set(['OB', 'OW', 'OF', 'SQ', 'UT', 'UN', 'UC', 'UR', 'OD', 'OL']);

class Writer {
  private chunks: Uint8Array[] = [];
  size = 0;
  push(b: Uint8Array) {
    this.chunks.push(b);
    this.size += b.length;
  }
  u16(v: number) {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, v, true);
    this.push(b);
  }
  u32(v: number) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0, true);
    this.push(b);
  }
  bytes(): Uint8Array {
    const out = new Uint8Array(this.size);
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  }
}

const enc = new TextEncoder();

function valueBytes(vr: string, v: Value): Uint8Array {
  if (v === undefined) return new Uint8Array(0);
  if (v instanceof Uint8Array) {
    if (v.length % 2) {
      const p = new Uint8Array(v.length + 1);
      p.set(v);
      return p;
    }
    return v;
  }
  const nums = typeof v === 'number' ? [v] : Array.isArray(v) && typeof v[0] === 'number' ? (v as number[]) : null;
  if (nums && ['US', 'UL', 'SS', 'SL', 'FL', 'FD', 'AT'].includes(vr)) {
    const sz = vr === 'US' || vr === 'SS' ? 2 : vr === 'FD' ? 8 : 4;
    const b = new Uint8Array(nums.length * sz);
    const dv = new DataView(b.buffer);
    nums.forEach((x, i) => {
      if (vr === 'US') dv.setUint16(i * 2, x, true);
      else if (vr === 'SS') dv.setInt16(i * 2, x, true);
      else if (vr === 'AT') {
        dv.setUint16(i * 4, x >>> 16, true);
        dv.setUint16(i * 4 + 2, x & 0xffff, true);
      } else if (vr === 'UL') dv.setUint32(i * 4, x, true);
      else if (vr === 'SL') dv.setInt32(i * 4, x, true);
      else if (vr === 'FL') dv.setFloat32(i * 4, x, true);
      else dv.setFloat64(i * 8, x, true);
    });
    return b;
  }
  let s: string;
  if (nums) s = nums.map((x) => formatDS(x, vr)).join('\\');
  else s = String(v);
  const b = enc.encode(s);
  if (b.length % 2 === 0) return b;
  const p = new Uint8Array(b.length + 1);
  p.set(b);
  p[b.length] = vr === 'UI' ? 0 : 0x20;
  return p;
}

/** DS/IS: no máximo 16 caracteres. */
function formatDS(x: number, vr: string): string {
  if (vr === 'IS') return String(Math.round(x));
  if (Number.isInteger(x) && Math.abs(x) < 1e15) return String(x);
  for (let p = 10; p >= 1; p--) {
    const s = String(Number(x.toPrecision(p)));
    if (s.length <= 16) return s;
  }
  return x.toExponential(6);
}

function writeElements(w: Writer, items: Item) {
  const sorted = [...items].filter((e) => e[2] !== undefined).sort((a, b) => a[0] - b[0]);
  for (const [tag, vr, v] of sorted) {
    w.u16(tag >>> 16);
    w.u16(tag & 0xffff);
    w.push(enc.encode(vr));
    if (vr === 'SQ') {
      const inner = new Writer();
      for (const it of v as Item[]) {
        const iw = new Writer();
        writeElements(iw, it);
        inner.u16(0xfffe);
        inner.u16(0xe000);
        inner.u32(iw.size);
        inner.push(iw.bytes());
      }
      w.u16(0);
      w.u32(inner.size);
      w.push(inner.bytes());
      continue;
    }
    const b = valueBytes(vr, v);
    if (LONG_VR.has(vr)) {
      w.u16(0);
      w.u32(b.length);
    } else {
      if (b.length > 0xffff) throw new Error(`valor demasiado longo para ${vr} (${tag.toString(16)})`);
      w.u16(b.length);
    }
    w.push(b);
  }
}

/** Ficheiro DICOM Part 10 completo (preâmbulo + meta + conjunto de dados). */
export function writeDicomFile(sopClassUID: string, sopInstanceUID: string, dataset: Item): Uint8Array {
  const meta: Item = [
    [0x00020001, 'OB', new Uint8Array([0, 1])],
    [0x00020002, 'UI', sopClassUID],
    [0x00020003, 'UI', sopInstanceUID],
    [0x00020010, 'UI', '1.2.840.10008.1.2.1'],
    [0x00020012, 'UI', IMPLEMENTATION_UID],
    [0x00020013, 'SH', 'SURGIPLAN_1'],
  ];
  const mw = new Writer();
  writeElements(mw, meta);
  const w = new Writer();
  w.push(new Uint8Array(128));
  w.push(enc.encode('DICM'));
  writeElements(w, [[0x00020000, 'UL', mw.size]]);
  w.push(mw.bytes());
  writeElements(w, dataset);
  return w.bytes();
}

// ---------------------------------------------------------------- UIDs
export const IMPLEMENTATION_UID = '2.25.270818512836017427186386917433016742913';

/** UID aleatório no ramo 2.25 (UUID em decimal), como recomendado pela norma. */
export function newUID(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  return '2.25.' + n.toString();
}

const pad2 = (n: number) => String(n).padStart(2, '0');
function nowDA(d = new Date()) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
}
function nowTM(d = new Date()) {
  return `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

// ---------------------------------------------------------------- módulos comuns
export interface ExportStructure {
  id: number;
  name: string;
  color: string;
  /** tipo para RTSTRUCT: GTV, CTV, PTV, ORGAN, AVOIDANCE, EXTERNAL, CONTROL… */
  rtType?: string;
  algorithm?: 'MANUAL' | 'SEMIAUTOMATIC' | 'AUTOMATIC';
}

export interface ExportContext {
  volume: Volume;
  structs: Uint8Array;
  structures: ExportStructure[];
  refs: SeriesRefs | null;
  seriesDescription?: string;
  operator?: string;
}

function commonModules(ctx: ExportContext, modality: string, seriesUID: string, seriesNumber: number, frameOfRef: string): Item {
  const r = ctx.refs;
  const st = r?.study;
  const d = new Date();
  return [
    // doente
    [0x00100010, 'PN', st?.patientName || 'Anonimo^SurgiPlan'],
    [0x00100020, 'LO', st?.patientID || 'SURGIPLAN'],
    [0x00100030, 'DA', st?.patientBirthDate ?? ''],
    [0x00100040, 'CS', st?.patientSex ?? ''],
    // estudo
    [0x0020000d, 'UI', st?.studyUID || newUID()],
    [0x00080020, 'DA', st?.studyDate || nowDA(d)],
    [0x00080030, 'TM', st?.studyTime || nowTM(d)],
    [0x00080090, 'PN', st?.referringPhysician ?? ''],
    [0x00200010, 'SH', st?.studyID ?? ''],
    [0x00080050, 'SH', st?.accessionNumber ?? ''],
    [0x00081030, 'LO', st?.studyDescription || undefined],
    // série
    [0x00080060, 'CS', modality],
    [0x0020000e, 'UI', seriesUID],
    [0x00200011, 'IS', String(seriesNumber)],
    [0x0008103e, 'LO', ctx.seriesDescription ?? 'SurgiPlan'],
    [0x00080021, 'DA', nowDA(d)],
    [0x00080031, 'TM', nowTM(d)],
    // referencial
    [0x00200052, 'UI', frameOfRef],
    [0x00201040, 'LO', ''],
    // equipamento
    [0x00080070, 'LO', 'SurgiPlan'],
    [0x00081090, 'LO', 'SurgiPlan'],
    [0x00181000, 'LO', '1'],
    [0x00181020, 'LO', '1.0'],
    // SOP comum
    [0x00080005, 'CS', 'ISO_IR 192'],
    [0x00080012, 'DA', nowDA(d)],
    [0x00080013, 'TM', nowTM(d)],
    [0x00200013, 'IS', '1'],
    [0x00080023, 'DA', nowDA(d)],
    [0x00080033, 'TM', nowTM(d)],
  ];
}

function referencedSeries(r: SeriesRefs | null): Item[] | undefined {
  if (!r) return undefined;
  return [
    [
      [0x0020000e, 'UI', r.seriesUID],
      [0x0008114a, 'SQ', r.instances.map((i) => [[0x00081150, 'UI', i.sopClassUID], [0x00081155, 'UI', i.sopInstanceUID]] as Item)],
    ],
  ];
}

// ---------------------------------------------------------------- cor → CIELab DICOM
export function hexToDicomLab(hex: string): number[] {
  const n = parseInt(hex.replace('#', ''), 16);
  const lin = (c: number) => {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const R = lin((n >> 16) & 255), G = lin((n >> 8) & 255), B = lin(n & 255);
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const L = 116 * f(Y) - 16, a = 500 * (f(X) - f(Y)), b = 200 * (f(Y) - f(Z));
  return [Math.round((L / 100) * 65535), Math.round(((a + 128) / 255) * 65535), Math.round(((b + 128) / 255) * 65535)].map((x) => Math.max(0, Math.min(65535, x)));
}

const hexToRGB = (hex: string) => {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** Códigos SNOMED CT (genéricos) para a categoria/tipo do segmento. */
function segmentCodes(name: string): { cat: [string, string]; type: [string, string] } {
  if (/tumor|neoplasia|gtv|lesão/i.test(name)) return { cat: ['49755003', 'Morphologically Altered Structure'], type: ['108369006', 'Neoplasm'] };
  if (/adenopatia|gânglio/i.test(name)) return { cat: ['49755003', 'Morphologically Altered Structure'], type: ['59441001', 'Lymph node'] };
  if (/margem/i.test(name)) return { cat: ['91723000', 'Anatomical Structure'], type: ['91723000', 'Anatomical Structure'] };
  if (/art[ée]ria|carótida/i.test(name)) return { cat: ['91723000', 'Anatomical Structure'], type: ['51114001', 'Artery'] };
  if (/veia|jugular/i.test(name)) return { cat: ['91723000', 'Anatomical Structure'], type: ['29092000', 'Vein'] };
  if (/nervo|ramo marginal/i.test(name)) return { cat: ['91723000', 'Anatomical Structure'], type: ['3057000', 'Nerve'] };
  if (/mandíbula/i.test(name)) return { cat: ['91723000', 'Anatomical Structure'], type: ['91609006', 'Mandible'] };
  if (/glândula|parótida|tiroide/i.test(name)) return { cat: ['91723000', 'Anatomical Structure'], type: ['23451007', 'Gland'] };
  if (/músculo/i.test(name)) return { cat: ['91723000', 'Anatomical Structure'], type: ['71616004', 'Muscle'] };
  if (/osso|vértebra|clavícula|crânio|hioide/i.test(name)) return { cat: ['91723000', 'Anatomical Structure'], type: ['272673000', 'Bone'] };
  return { cat: ['91723000', 'Anatomical Structure'], type: ['91723000', 'Anatomical Structure'] };
}

const code = (c: [string, string]): Item[] => [[[0x00080100, 'SH', c[0]], [0x00080102, 'SH', 'SCT'], [0x00080104, 'LO', c[1]]]];

// ---------------------------------------------------------------- SEG
/** DICOM SEG binário: um segmento por estrutura, só com os cortes onde a estrutura existe. */
export function buildSEG(ctx: ExportContext): { bytes: Uint8Array; sopInstanceUID: string; frames: number } {
  const v = ctx.volume;
  const [nx, ny, nz] = v.dims;
  const frameOfRef = ctx.refs?.study.frameOfReferenceUID || newUID();
  const seriesUID = newUID(), sop = newUID();
  const SOP_CLASS = '1.2.840.10008.5.1.4.1.1.66.4';
  const segs = ctx.structures;
  const segNum = new Map(segs.map((s, i) => [s.id, i + 1]));
  // quais cortes têm cada segmento
  const present: Set<number>[] = segs.map(() => new Set());
  for (let k = 0; k < nz; k++)
    for (let q = k * nx * ny, e = q + nx * ny; q < e; q++) {
      const n = segNum.get(ctx.structs[q]);
      if (n) present[n - 1].add(k);
    }
  const frames: { seg: number; k: number }[] = [];
  segs.forEach((_, si) => [...present[si]].sort((a, b) => a - b).forEach((k) => frames.push({ seg: si + 1, k })));
  if (!frames.length) throw new Error('As estruturas escolhidas estão vazias.');
  const frameBits = nx * ny;
  const pix = new Uint8Array(Math.ceil((frames.length * frameBits) / 8));
  frames.forEach((f, fi) => {
    const id = segs[f.seg - 1].id;
    const base = f.k * nx * ny, bit0 = fi * frameBits;
    // linhas = y (j), colunas = x (i)
    for (let q = 0; q < frameBits; q++)
      if (ctx.structs[base + q] === id) {
        const b = bit0 + q;
        pix[b >> 3] |= 1 << (b & 7);
      }
  });
  const dimOrg = newUID();
  const ds: Item = [
    ...commonModules(ctx, 'SEG', seriesUID, 900, frameOfRef),
    [0x00080016, 'UI', SOP_CLASS],
    [0x00080018, 'UI', sop],
    [0x00080008, 'CS', 'DERIVED\\PRIMARY'],
    [0x00200020, 'CS', 'L\\P'],
    [0x00280002, 'US', 1],
    [0x00280004, 'CS', 'MONOCHROME2'],
    [0x00280008, 'IS', String(frames.length)],
    [0x00280010, 'US', ny],
    [0x00280011, 'US', nx],
    [0x00280100, 'US', 1],
    [0x00280101, 'US', 1],
    [0x00280102, 'US', 0],
    [0x00280103, 'US', 0],
    [0x00282110, 'CS', '00'],
    [0x00700080, 'CS', 'SURGIPLAN'],
    [0x00700081, 'LO', 'Plano cirúrgico SurgiPlan'],
    [0x00700084, 'PN', ctx.operator ?? ''],
    [0x00620001, 'CS', 'BINARY'],
    [
      0x00620002,
      'SQ',
      segs.map((s, i) => {
        const c = segmentCodes(s.name);
        const alg = s.algorithm ?? 'SEMIAUTOMATIC';
        return [
          [0x00620004, 'US', i + 1],
          [0x00620005, 'LO', s.name.slice(0, 64)],
          [0x00620008, 'CS', alg],
          [0x00620009, 'LO', alg === 'MANUAL' ? undefined : 'SurgiPlan'],
          [0x0062000d, 'US', hexToDicomLab(s.color)],
          [0x00620003, 'SQ', code(c.cat)],
          [0x0062000f, 'SQ', code(c.type)],
        ] as Item;
      }),
    ],
    [0x00209221, 'SQ', [[[0x00209164, 'UI', dimOrg]]]],
    [
      0x00209222,
      'SQ',
      [
        [[0x00209164, 'UI', dimOrg], [0x00209165, 'AT', [(0x0062 << 16) | 0x000b]], [0x00209167, 'AT', [(0x0062 << 16) | 0x000a]], [0x00209421, 'LO', 'Segmento']],
        [[0x00209164, 'UI', dimOrg], [0x00209165, 'AT', [(0x0020 << 16) | 0x0032]], [0x00209167, 'AT', [(0x0020 << 16) | 0x9113]], [0x00209421, 'LO', 'Posição']],
      ],
    ],
    [
      0x52009229,
      'SQ',
      [
        [
          [0x00289110, 'SQ', [[[0x00280030, 'DS', [v.spacing[1], v.spacing[0]]], [0x00180050, 'DS', v.spacing[2]], [0x00180088, 'DS', v.spacing[2]]]]],
          [0x00209116, 'SQ', [[[0x00200037, 'DS', [1, 0, 0, 0, 1, 0]]]]],
        ],
      ],
    ],
    [
      0x52009230,
      'SQ',
      frames.map((f) => {
        const z = v.origin[2] + f.k * v.spacing[2];
        // posição: índice da posição ordenada por z (1…nz)
        return [
          [0x00209111, 'SQ', [[[0x00209157, 'UL', [f.seg, f.k + 1]]]]],
          [0x00209113, 'SQ', [[[0x00200032, 'DS', [v.origin[0], v.origin[1], z]]]]],
          [0x0062000a, 'SQ', [[[0x0062000b, 'US', f.seg]]]],
        ] as Item;
      }),
    ],
    [0x00081115, 'SQ', referencedSeries(ctx.refs)],
    [0x7fe00010, 'OB', pix],
  ];
  return { bytes: writeDicomFile(SOP_CLASS, sop, ds), sopInstanceUID: sop, frames: frames.length };
}

// ---------------------------------------------------------------- contornos (marching squares)
/**
 * Contornos fechados de uma máscara 2D (w × h, índice x + w·y), em coordenadas de pixel
 * (pontos a meio das arestas entre pixels dentro/fora). Exteriores e buracos.
 */
export function marchingSquares(mask: Uint8Array, w: number, h: number): [number, number][][] {
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? mask[x + w * y] : 0);
  // vértices da grelha de células: célula (cx, cy) tem cantos (cx-1..cx, cy-1..cy)
  const W = w + 1;
  // chave de aresta: horizontal entre (x,y)-(x+1,y): 2*(x + (W+1)*y) ; vertical (x,y)-(x,y+1): +1
  const S = W + 1;
  const hk = (x: number, y: number) => 2 * ((x + 1) + S * (y + 1));
  const vk = (x: number, y: number) => 2 * ((x + 1) + S * (y + 1)) + 1;
  const pt = (k: number): [number, number] => {
    const base = k >> 1, x = (base % S) - 1, y = Math.floor(base / S) - 1;
    return k & 1 ? [x, y + 0.5] : [x + 0.5, y];
  };
  const next = new Map<number, number>();
  const link = (a: number, b: number) => next.set(a, b); // orientado: percorre com o interior à esquerda
  for (let y = -1; y < h; y++)
    for (let x = -1; x < w; x++) {
      const tl = at(x, y), tr = at(x + 1, y), br = at(x + 1, y + 1), bl = at(x, y + 1);
      const c = (tl ? 8 : 0) | (tr ? 4 : 0) | (br ? 2 : 0) | (bl ? 1 : 0);
      if (c === 0 || c === 15) continue;
      const top = hk(x, y), right = vk(x + 1, y), bottom = hk(x, y + 1), left = vk(x, y);
      switch (c) {
        case 1: link(left, bottom); break;
        case 2: link(bottom, right); break;
        case 3: link(left, right); break;
        case 4: link(right, top); break;
        case 5: link(left, top); link(right, bottom); break; // diagonais separadas
        case 6: link(bottom, top); break;
        case 7: link(left, top); break;
        case 8: link(top, left); break;
        case 9: link(top, bottom); break;
        case 10: link(top, right); link(bottom, left); break;
        case 11: link(top, right); break;
        case 12: link(right, left); break;
        case 13: link(right, bottom); break;
        case 14: link(bottom, left); break;
      }
    }
  const loops: [number, number][][] = [];
  const seen = new Set<number>();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop: [number, number][] = [];
    let k: number | undefined = start;
    while (k !== undefined && !seen.has(k)) {
      seen.add(k);
      loop.push(pt(k));
      k = next.get(k);
    }
    if (loop.length >= 3) loops.push(simplify(loop));
  }
  return loops;
}

/** Remove pontos colineares. */
function simplify(p: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  const n = p.length;
  for (let i = 0; i < n; i++) {
    const a = p[(i - 1 + n) % n], b = p[i], c = p[(i + 1) % n];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cr) > 1e-9) out.push(b);
  }
  return out.length >= 3 ? out : p;
}

// ---------------------------------------------------------------- RTSTRUCT
export function buildRTSTRUCT(ctx: ExportContext): { bytes: Uint8Array; sopInstanceUID: string; contours: number } {
  const v = ctx.volume;
  const [nx, ny, nz] = v.dims;
  const frameOfRef = ctx.refs?.study.frameOfReferenceUID || newUID();
  const studyUID = ctx.refs?.study.studyUID || undefined;
  const seriesUID = newUID(), sop = newUID();
  const SOP_CLASS = '1.2.840.10008.5.1.4.1.1.481.3';
  // planos dos contornos: cortes originais (se houver) para coincidir com a TAC do planeamento
  const planes: { z: number; k: number; inst?: { sopClassUID: string; sopInstanceUID: string } }[] = [];
  if (ctx.refs?.instances.length) {
    for (const ins of [...ctx.refs.instances].sort((a, b) => a.z - b.z)) {
      const k = Math.round((ins.z - v.origin[2]) / v.spacing[2]);
      if (k >= 0 && k < nz) planes.push({ z: ins.z, k, inst: ins });
    }
  } else for (let k = 0; k < nz; k++) planes.push({ z: v.origin[2] + k * v.spacing[2], k });

  const slice = new Uint8Array(nx * ny);
  let total = 0;
  const roiContours: Item[] = [];
  const roiSet: Item[] = [];
  const obs: Item[] = [];
  ctx.structures.forEach((s, si) => {
    const roi = si + 1;
    const contours: Item[] = [];
    for (const pl of planes) {
      let any = false;
      for (let q = 0, b = pl.k * nx * ny; q < nx * ny; q++) {
        const on = ctx.structs[b + q] === s.id ? 1 : 0;
        slice[q] = on;
        if (on) any = true;
      }
      if (!any) continue;
      for (const loop of marchingSquares(slice, nx, ny)) {
        const data: number[] = [];
        for (const [x, y] of loop) data.push(v.origin[0] + x * v.spacing[0], v.origin[1] + y * v.spacing[1], pl.z);
        contours.push([
          [0x30060016, 'SQ', pl.inst ? [[[0x00081150, 'UI', pl.inst.sopClassUID], [0x00081155, 'UI', pl.inst.sopInstanceUID]]] : undefined],
          [0x30060042, 'CS', 'CLOSED_PLANAR'],
          [0x30060046, 'IS', String(loop.length)],
          [0x30060050, 'DS', data.map((x) => Math.round(x * 100) / 100)],
        ]);
      }
    }
    total += contours.length;
    roiSet.push([
      [0x30060022, 'IS', String(roi)],
      [0x30060024, 'UI', frameOfRef],
      [0x30060026, 'LO', s.name.slice(0, 64)],
      [0x30060036, 'CS', s.algorithm ?? 'SEMIAUTOMATIC'],
    ]);
    roiContours.push([
      [0x3006002a, 'IS', hexToRGB(s.color).map(String).join('\\')],
      [0x30060084, 'IS', String(roi)],
      [0x30060040, 'SQ', contours],
    ]);
    obs.push([
      [0x30060082, 'IS', String(roi)],
      [0x30060084, 'IS', String(roi)],
      [0x300600a4, 'CS', s.rtType ?? 'ORGAN'],
      [0x300600a6, 'PN', ''],
    ]);
  });
  const ds: Item = [
    ...commonModules(ctx, 'RTSTRUCT', seriesUID, 901, frameOfRef),
    [0x00080016, 'UI', SOP_CLASS],
    [0x00080018, 'UI', sop],
    [0x30060002, 'SH', 'SURGIPLAN'],
    [0x30060004, 'LO', 'Plano cirúrgico SurgiPlan'],
    [0x30060008, 'DA', nowDA()],
    [0x30060009, 'TM', nowTM()],
    [
      0x30060010,
      'SQ',
      [
        [
          [0x00200052, 'UI', frameOfRef],
          [
            0x30060012,
            'SQ',
            ctx.refs
              ? [
                  [
                    [0x00081150, 'UI', '1.2.840.10008.3.1.2.3.1'],
                    [0x00081155, 'UI', studyUID],
                    [
                      0x30060014,
                      'SQ',
                      [
                        [
                          [0x0020000e, 'UI', ctx.refs.seriesUID],
                          [0x30060016, 'SQ', ctx.refs.instances.map((i) => [[0x00081150, 'UI', i.sopClassUID], [0x00081155, 'UI', i.sopInstanceUID]] as Item)],
                        ],
                      ],
                    ],
                  ],
                ]
              : undefined,
          ],
        ],
      ],
    ],
    [0x30060020, 'SQ', roiSet],
    [0x30060039, 'SQ', roiContours],
    [0x30060080, 'SQ', obs],
  ];
  // o estudo tem de coincidir com o referenciado
  if (studyUID) for (const e of ds) if (e[0] === 0x0020000d) e[2] = studyUID;
  return { bytes: writeDicomFile(SOP_CLASS, sop, ds), sopInstanceUID: sop, contours: total };
}

/** Tipo RT sugerido a partir do nome. */
export function rtTypeFor(name: string, critical: boolean): string {
  if (/tumor|gtv|neoplasia/i.test(name)) return 'GTV';
  if (/margem/i.test(name)) return 'CTV';
  if (/adenopatia/i.test(name)) return 'GTV';
  if (/nível .* \(esvaziamento\)/i.test(name)) return 'CTV';
  if (critical) return 'AVOIDANCE';
  return 'ORGAN';
}

export const centroidOf = (pts: Vec3[]): Vec3 => {
  const c: Vec3 = [0, 0, 0];
  for (const p of pts) for (let a = 0; a < 3; a++) c[a] += p[a] / pts.length;
  return c;
};
