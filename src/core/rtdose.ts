/**
 * RT Dose (DICOM RTDOSE): leitura da grelha de dose, reamostragem para a grelha da TAC,
 * histogramas dose-volume (DVH) e estatísticas por estrutura.
 */
import * as dicomParserNs from 'dicom-parser';
import type { DataSet } from 'dicom-parser';
import { transformPoint, type RigidTransform } from './fusion';
import type { Vec3, Volume } from './volume';

const dicomParser: typeof dicomParserNs = ((dicomParserNs as any).default ?? dicomParserNs) as typeof dicomParserNs;

export interface RTDose {
  rows: number;
  cols: number;
  frames: number;
  /** espaçamento [entre linhas, entre colunas] (mm) */
  pixelSpacing: [number, number];
  ipp: Vec3;
  rowDir: Vec3;
  colDir: Vec3;
  normal: Vec3;
  /** posição de cada plano ao longo da normal, relativa a ipp (mm), crescente */
  offsets: number[];
  /** dose em Gy (ou relativa), índice = c + cols·(r + rows·f) */
  data: Float32Array;
  units: string;
  type: string;
  summation: string;
  frameOfReferenceUID: string;
  studyUID: string;
  description: string;
  maxDose: number;
}

const nums = (ds: DataSet, tag: string): number[] => (ds.string(tag) ?? '').split('\\').filter((x) => x !== '').map(Number);

export function isRTDose(buf: ArrayBuffer): boolean {
  try {
    const ds = dicomParser.parseDicom(new Uint8Array(buf), { untilTag: 'x00080061' } as any);
    return ds.string('x00080060') === 'RTDOSE';
  } catch {
    return false;
  }
}

export function parseRTDose(buf: ArrayBuffer): RTDose {
  const bytes = new Uint8Array(buf);
  const ds = dicomParser.parseDicom(bytes);
  if (ds.string('x00080060') !== 'RTDOSE') throw new Error('O ficheiro não é um RTDOSE.');
  const ts = ds.string('x00020010') ?? '1.2.840.10008.1.2';
  if (!['1.2.840.10008.1.2', '1.2.840.10008.1.2.1'].includes(ts)) throw new Error(`RTDOSE com sintaxe de transferência ${ts} não suportada.`);
  const rows = ds.uint16('x00280010') ?? 0, cols = ds.uint16('x00280011') ?? 0;
  const frames = ds.intString('x00280008') ?? 1;
  const ps = nums(ds, 'x00280030');
  const ipp = nums(ds, 'x00200032') as Vec3;
  const iop = nums(ds, 'x00200037');
  if (!rows || !cols || ps.length < 2 || ipp.length < 3 || iop.length < 6) throw new Error('RTDOSE sem geometria completa.');
  const rowDir: Vec3 = [iop[0], iop[1], iop[2]], colDir: Vec3 = [iop[3], iop[4], iop[5]];
  const normal: Vec3 = [rowDir[1] * colDir[2] - rowDir[2] * colDir[1], rowDir[2] * colDir[0] - rowDir[0] * colDir[2], rowDir[0] * colDir[1] - rowDir[1] * colDir[0]];
  let offsets = nums(ds, 'x3004000c');
  if (offsets.length !== frames) {
    const th = ds.floatString('x00180050') ?? 0;
    offsets = Array.from({ length: frames }, (_, f) => f * th);
  }
  // offsets relativos (tipo 2 da norma: o primeiro pode ser a coordenada absoluta igual a ipp·normal)
  const ippN = ipp[0] * normal[0] + ipp[1] * normal[1] + ipp[2] * normal[2];
  if (Math.abs(offsets[0]) > 1e-3 && Math.abs(offsets[0] - ippN) < 1e-2) offsets = offsets.map((o) => o - ippN);
  const scaling = ds.floatString('x3004000e') ?? 1;
  const bits = ds.uint16('x00280100') ?? 32;
  const signed = (ds.uint16('x00280103') ?? 0) === 1;
  const pix = ds.elements.x7fe00010;
  if (!pix) throw new Error('RTDOSE sem dados de píxeis.');
  const n = rows * cols * frames;
  const dv = new DataView(bytes.buffer, bytes.byteOffset + pix.dataOffset, Math.min(pix.length, bytes.length - pix.dataOffset));
  const data = new Float32Array(n);
  const bpp = bits / 8;
  if (dv.byteLength < n * bpp) throw new Error('RTDOSE truncado.');
  for (let i = 0; i < n; i++) {
    const v = bits === 32 ? (signed ? dv.getInt32(i * 4, true) : dv.getUint32(i * 4, true)) : bits === 16 ? (signed ? dv.getInt16(i * 2, true) : dv.getUint16(i * 2, true)) : dv.getUint8(i);
    data[i] = v * scaling;
  }
  let maxDose = 0;
  for (let i = 0; i < n; i++) if (data[i] > maxDose) maxDose = data[i];
  // planos por ordem crescente
  const order = offsets.map((o, i) => [o, i]).sort((a, b) => a[0] - b[0]);
  if (order.some(([, i], k) => i !== k)) {
    const sorted = new Float32Array(n), plane = rows * cols;
    order.forEach(([, f], k) => sorted.set(data.subarray(f * plane, (f + 1) * plane), k * plane));
    data.set(sorted);
    offsets = order.map(([o]) => o);
  }
  return {
    rows, cols, frames, pixelSpacing: [ps[0], ps[1]], ipp, rowDir, colDir, normal, offsets, data,
    units: ds.string('x30040002') ?? 'GY', type: ds.string('x30040004') ?? '', summation: ds.string('x3004000a') ?? '',
    frameOfReferenceUID: ds.string('x00200052') ?? '', studyUID: ds.string('x0020000d') ?? '',
    description: ds.string('x0008103e') ?? ds.string('x30040006') ?? '', maxDose,
  };
}

/** Dose num ponto LPS (trilinear; 0 fora da grelha). */
export function sampleDose(d: RTDose, p: Vec3): number {
  const q: Vec3 = [p[0] - d.ipp[0], p[1] - d.ipp[1], p[2] - d.ipp[2]];
  const u = (q[0] * d.rowDir[0] + q[1] * d.rowDir[1] + q[2] * d.rowDir[2]) / d.pixelSpacing[1];
  const v = (q[0] * d.colDir[0] + q[1] * d.colDir[1] + q[2] * d.colDir[2]) / d.pixelSpacing[0];
  const w = q[0] * d.normal[0] + q[1] * d.normal[1] + q[2] * d.normal[2];
  const off = d.offsets;
  if (u < 0 || v < 0 || u > d.cols - 1 || v > d.rows - 1) return 0;
  let f0: number, fw: number;
  if (d.frames === 1) {
    if (Math.abs(w - off[0]) > 1) return 0;
    f0 = 0;
    fw = 0;
  } else {
    if (w < off[0] || w > off[d.frames - 1]) return 0;
    let lo = 0, hi = d.frames - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (off[m] <= w) lo = m;
      else hi = m;
    }
    f0 = lo;
    fw = (w - off[lo]) / Math.max(1e-6, off[hi] - off[lo]);
    if (hi === lo) fw = 0;
  }
  const c0 = Math.min(d.cols - 2, Math.floor(u)), r0 = Math.min(d.rows - 2, Math.floor(v));
  const a = d.cols > 1 ? u - c0 : 0, b = d.rows > 1 ? v - r0 : 0;
  const plane = d.rows * d.cols;
  const at = (f: number) => {
    const o = f * plane + r0 * d.cols + Math.max(0, c0);
    const D = d.data;
    const x0 = D[o] * (1 - a) + (d.cols > 1 ? D[o + 1] * a : 0);
    const x1 = d.rows > 1 ? D[o + d.cols] * (1 - a) + (d.cols > 1 ? D[o + d.cols + 1] * a : 0) : x0;
    return x0 * (1 - b) + x1 * b;
  };
  const d0 = at(f0);
  return fw > 0 && f0 + 1 < d.frames ? d0 * (1 - fw) + at(f0 + 1) * fw : d0;
}

/** Dose na grelha da TAC principal. T: TAC principal → referencial da dose (omitido = mesmo referencial). */
export function doseToGrid(d: RTDose, grid: Pick<Volume, 'dims' | 'origin' | 'spacing'>, T?: RigidTransform): Float32Array {
  const [nx, ny, nz] = grid.dims;
  const out = new Float32Array(nx * ny * nz);
  let q = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, q++) {
        const x: Vec3 = [grid.origin[0] + i * grid.spacing[0], grid.origin[1] + j * grid.spacing[1], grid.origin[2] + k * grid.spacing[2]];
        out[q] = sampleDose(d, T ? transformPoint(T, x) : x);
      }
  return out;
}

export interface DoseStats {
  id: number;
  name: string;
  volumeCm3: number;
  dmin: number;
  dmean: number;
  dmax: number;
  /** dose mínima nos 2 cm³ mais irradiados */
  d2cc: number;
  /** V_x: % do volume com dose ≥ x Gy */
  v: Record<number, number>;
  /** DVH cumulativo: dose (Gy) e % volume */
  dvh: { dose: number[]; pct: number[] };
}

export const DVH_LEVELS = [30, 40, 50, 60, 66, 70];

/** Estatísticas de dose e DVH cumulativo de uma estrutura. */
export function doseStats(dose: Float32Array, structs: Uint8Array, id: number, name: string, voxelMm3: number, binGy = 0.5): DoseStats | null {
  const vals: number[] = [];
  for (let i = 0; i < structs.length; i++) if (structs[i] === id) vals.push(dose[i]);
  if (!vals.length) return null;
  vals.sort((a, b) => a - b);
  const n = vals.length;
  const mean = vals.reduce((s, x) => s + x, 0) / n;
  const n2cc = Math.round(2000 / voxelMm3);
  const v: Record<number, number> = {};
  const geq = (x: number) => {
    let lo = 0, hi = n;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (vals[m] < x) lo = m + 1;
      else hi = m;
    }
    return ((n - lo) / n) * 100;
  };
  for (const L of DVH_LEVELS) v[L] = geq(L);
  const dmax = vals[n - 1];
  const dx: number[] = [], pct: number[] = [];
  for (let x = 0; x <= dmax + binGy; x += binGy) {
    dx.push(x);
    pct.push(geq(x));
  }
  return {
    id, name, volumeCm3: (n * voxelMm3) / 1000, dmin: vals[0], dmean: mean, dmax,
    d2cc: n >= n2cc ? vals[n - n2cc] : vals[0], v, dvh: { dose: dx, pct },
  };
}

/**
 * Dose equivalente em frações de 2 Gy (modelo linear-quadrático): EQD2 = D·(d + α/β)/(2 + α/β),
 * com d = D/n por voxel. α/β típicos: 10 (tumor, mucosa aguda), 3 (tecidos tardios, osso), 2 (medula).
 */
export function toEQD2(dose: Float32Array, fractions: number, alphaBeta: number): Float32Array {
  const n = Math.max(1, fractions), out = new Float32Array(dose.length);
  for (let i = 0; i < dose.length; i++) {
    const D = dose[i];
    out[i] = D > 0 ? (D * (D / n + alphaBeta)) / (2 + alphaBeta) : 0;
  }
  return out;
}

/**
 * Soma de cursos (na mesma grelha): física (Gy) ou em EQD2 (cada curso convertido com o seu
 * número de frações e depois somado — adequado à reirradiação).
 */
export function combineDoses(courses: { data: Float32Array; fractions: number }[], mode: 'física' | 'EQD2', alphaBeta = 3): Float32Array {
  if (!courses.length) throw new Error('Escolha pelo menos um curso de dose.');
  const out = new Float32Array(courses[0].data.length);
  for (const c of courses) {
    const d = mode === 'EQD2' ? toEQD2(c.data, c.fractions, alphaBeta) : c.data;
    for (let i = 0; i < out.length; i++) out[i] += d[i];
  }
  return out;
}
