/**
 * Importação de objetos DICOM de segmentação: RTSTRUCT (contornos planares por ROI) e SEG (máscaras
 * binárias ou fracionárias por segmento), rasterizados na grelha do volume (axial, LPS).
 */
import * as dicomParserNs from 'dicom-parser';
import type { DataSet } from 'dicom-parser';
import type { Volume } from './volume';

const dicomParser: typeof dicomParserNs = ((dicomParserNs as any).default ?? dicomParserNs) as typeof dicomParserNs;

export interface ImportedStructure {
  name: string;
  color: string;
  /** índices dos voxels no volume */
  voxels: Int32Array;
  source: 'RTSTRUCT' | 'SEG';
  /** tipo RT (ORGAN, GTV, PTV…) quando existe */
  rtType?: string;
}

export interface ImportResult {
  kind: 'RTSTRUCT' | 'SEG';
  frameOfReferenceUID: string;
  structures: ImportedStructure[];
  warnings: string[];
}

/** Texto com o conjunto de caracteres do objeto (UTF-8 quando «ISO_IR 192»; latin-1 por omissão). */
let utf8 = false;
function str(ds: DataSet, tag: string): string | undefined {
  const el = ds.elements[tag];
  if (!el) return undefined;
  if (!utf8) return ds.string(tag);
  const raw = ds.byteArray.subarray(el.dataOffset, el.dataOffset + el.length);
  return new TextDecoder('utf-8').decode(raw).replace(/[\0 ]+$/, '').trim();
}
const setCharset = (ds: DataSet) => {
  utf8 = /ISO_IR 192/.test(ds.string('x00080005') ?? '');
};

const nums = (ds: DataSet, tag: string): number[] => (ds.string(tag) ?? '').split('\\').filter((x) => x.trim() !== '').map(Number);

export function dicomKind(buf: ArrayBuffer): 'RTSTRUCT' | 'SEG' | null {
  try {
    const ds = dicomParser.parseDicom(new Uint8Array(buf), { untilTag: 'x00080061' } as any);
    const m = ds.string('x00080060');
    return m === 'RTSTRUCT' || m === 'SEG' ? m : null;
  } catch {
    return null;
  }
}

const hex = (r: number, g: number, b: number) => '#' + [r, g, b].map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('');

/** CIELab DICOM (0–65535) → #rrggbb (D65). */
export function dicomLabToHex(lab: number[]): string {
  const L = (lab[0] / 65535) * 100, a = (lab[1] / 65535) * 255 - 128, b = (lab[2] / 65535) * 255 - 128;
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const inv = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  const X = inv(fx) * 0.95047, Y = inv(fy), Z = inv(fz) * 1.08883;
  const R = 3.2406 * X - 1.5372 * Y - 0.4986 * Z, G = -0.9689 * X + 1.8758 * Y + 0.0415 * Z, B = 0.0557 * X - 0.204 * Y + 1.057 * Z;
  const gam = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  return hex(gam(R), gam(G), gam(B));
}

const PALETTE = ['#e6194b', '#3cb44b', '#ffe119', '#4363d8', '#f58231', '#911eb4', '#46f0f0', '#f032e6', '#bcf60c', '#fabebe'];

/** Preenche um polígono (coordenadas de voxel contínuas) num corte, por paridade (buracos se sobrepostos). */
function fillPolygon(mask: Uint8Array, nx: number, ny: number, pts: number[][]) {
  let ymin = Infinity, ymax = -Infinity;
  for (const p of pts) {
    if (p[1] < ymin) ymin = p[1];
    if (p[1] > ymax) ymax = p[1];
  }
  const j0 = Math.max(0, Math.ceil(ymin)), j1 = Math.min(ny - 1, Math.floor(ymax));
  const xs: number[] = [];
  for (let j = j0; j <= j1; j++) {
    xs.length = 0;
    for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
      const [xa, ya] = pts[a], [xb, yb] = pts[b];
      if ((ya > j) !== (yb > j)) xs.push(xa + ((j - ya) / (yb - ya)) * (xb - xa));
    }
    xs.sort((p, q) => p - q);
    for (let t = 0; t + 1 < xs.length; t += 2) {
      const i0 = Math.max(0, Math.ceil(xs[t])), i1 = Math.min(nx - 1, Math.floor(xs[t + 1]));
      for (let i = i0; i <= i1; i++) mask[j * nx + i] ^= 1;
    }
  }
}

export function parseRTSTRUCT(buf: ArrayBuffer, vol: Pick<Volume, 'dims' | 'spacing' | 'origin'>): ImportResult {
  const ds = dicomParser.parseDicom(new Uint8Array(buf));
  if (ds.string('x00080060') !== 'RTSTRUCT') throw new Error('O ficheiro não é um RTSTRUCT.');
  setCharset(ds);
  const [nx, ny, nz] = vol.dims;
  const warnings: string[] = [];
  const names = new Map<number, { name: string; frame: string }>();
  for (const it of ds.elements.x30060020?.items ?? []) {
    const d = it.dataSet!;
    names.set(Number(d.string('x30060022')), { name: str(d, 'x30060026') ?? 'ROI', frame: d.string('x30060024') ?? '' });
  }
  const types = new Map<number, string>();
  for (const it of ds.elements.x30060080?.items ?? []) {
    const d = it.dataSet!;
    types.set(Number(d.string('x30060084')), d.string('x300600a4') ?? '');
  }
  let frame = '';
  const structures: ImportedStructure[] = [];
  let outside = 0, nonAxial = 0;
  (ds.elements.x30060039?.items ?? []).forEach((it, ri) => {
    const d = it.dataSet!;
    const num = Number(d.string('x30060084'));
    const info = names.get(num) ?? { name: `ROI ${num}`, frame: '' };
    frame ||= info.frame;
    const col = nums(d, 'x3006002a');
    // contornos agrupados por corte; paridade entre contornos do mesmo corte (buracos)
    const perSlice = new Map<number, number[][][]>();
    for (const c of d.elements.x30060040?.items ?? []) {
      const cd = c.dataSet!;
      const type = cd.string('x30060042') ?? 'CLOSED_PLANAR';
      if (type === 'POINT' || type === 'OPEN_NONPLANAR') continue;
      const pts = nums(cd, 'x30060050');
      if (pts.length < 9) continue;
      const z0 = pts[2];
      let zr = 0;
      for (let q = 2; q < pts.length; q += 3) zr = Math.max(zr, Math.abs(pts[q] - z0));
      if (zr > vol.spacing[2] / 2) {
        nonAxial++;
        continue;
      }
      const k = Math.round((z0 - vol.origin[2]) / vol.spacing[2]);
      if (k < 0 || k >= nz) {
        outside++;
        continue;
      }
      const poly: number[][] = [];
      for (let q = 0; q < pts.length; q += 3) poly.push([(pts[q] - vol.origin[0]) / vol.spacing[0], (pts[q + 1] - vol.origin[1]) / vol.spacing[1]]);
      if (!perSlice.has(k)) perSlice.set(k, []);
      perSlice.get(k)!.push(poly);
    }
    const mask = new Uint8Array(nx * ny);
    const vox: number[] = [];
    for (const [k, polys] of perSlice) {
      mask.fill(0);
      for (const p of polys) fillPolygon(mask, nx, ny, p);
      const base = k * nx * ny;
      for (let q = 0; q < nx * ny; q++) if (mask[q]) vox.push(base + q);
    }
    if (!vox.length) return;
    structures.push({
      name: info.name, color: col.length === 3 ? hex(col[0], col[1], col[2]) : PALETTE[ri % PALETTE.length],
      voxels: Int32Array.from(vox), source: 'RTSTRUCT', rtType: types.get(num) || undefined,
    });
  });
  if (outside) warnings.push(`${outside} contorno(s) fora do volume aberto (outro exame ou corte parcial).`);
  if (nonAxial) warnings.push(`${nonAxial} contorno(s) não axiais ignorados.`);
  return { kind: 'RTSTRUCT', frameOfReferenceUID: frame || (ds.string('x00200052') ?? ''), structures, warnings };
}

export function parseSEG(buf: ArrayBuffer, vol: Pick<Volume, 'dims' | 'spacing' | 'origin'>): ImportResult {
  const bytes = new Uint8Array(buf);
  const ds = dicomParser.parseDicom(bytes);
  if (ds.string('x00080060') !== 'SEG') throw new Error('O ficheiro não é um DICOM SEG.');
  setCharset(ds);
  const ts = ds.string('x00020010') ?? '1.2.840.10008.1.2.1';
  if (!['1.2.840.10008.1.2', '1.2.840.10008.1.2.1'].includes(ts)) throw new Error(`SEG com sintaxe de transferência ${ts} não suportada (só não comprimido).`);
  const [nx, ny, nz] = vol.dims;
  const rows = ds.uint16('x00280010') ?? 0, cols = ds.uint16('x00280011') ?? 0;
  const bits = ds.uint16('x00280100') ?? 1;
  const nFrames = ds.intString('x00280008') ?? 1;
  const segType = ds.string('x00620001') ?? 'BINARY';
  const warnings: string[] = [];
  const shared = ds.elements.x52009229?.items?.[0]?.dataSet;
  const ps0 = shared?.elements.x00289110?.items?.[0]?.dataSet;
  const or0 = shared?.elements.x00209116?.items?.[0]?.dataSet;
  const segs = new Map<number, { name: string; color: string }>();
  (ds.elements.x00620002?.items ?? []).forEach((it, i) => {
    const d = it.dataSet!;
    const n = d.uint16('x00620004') ?? i + 1;
    const lab = [0, 1, 2].map((q) => d.uint16('x0062000d', q) ?? 0);
    segs.set(n, { name: str(d, 'x00620005') ?? `Segmento ${n}`, color: lab.some((x) => x) ? dicomLabToHex(lab) : PALETTE[i % PALETTE.length] });
  });
  const pe = ds.elements.x7fe00010;
  if (!pe) throw new Error('SEG sem dados de imagem.');
  const pix = bytes.subarray(pe.dataOffset, pe.dataOffset + pe.length);
  const frameBits = rows * cols;
  const perSeg = new Map<number, Set<number>>();
  let outside = 0;
  const frames = ds.elements.x52009230?.items ?? [];
  for (let f = 0; f < Math.min(nFrames, frames.length); f++) {
    const fd = frames[f].dataSet!;
    const segN = fd.elements.x0062000a?.items?.[0]?.dataSet?.uint16('x0062000b') ?? 1;
    const ipp = nums(fd.elements.x00209113?.items?.[0]?.dataSet ?? ds, 'x00200032');
    const orD = fd.elements.x00209116?.items?.[0]?.dataSet ?? or0;
    const psD = fd.elements.x00289110?.items?.[0]?.dataSet ?? ps0;
    const iop = orD ? nums(orD, 'x00200037') : [1, 0, 0, 0, 1, 0];
    const ps = psD ? nums(psD, 'x00280030') : [vol.spacing[1], vol.spacing[0]];
    if (ipp.length < 3) continue;
    if (!perSeg.has(segN)) perSeg.set(segN, new Set());
    const set = perSeg.get(segN)!;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const q = r * cols + c;
        let on: boolean;
        if (bits === 1) {
          const b = f * frameBits + q;
          on = ((pix[b >> 3] >> (b & 7)) & 1) === 1;
        } else on = pix[f * frameBits + q] >= (segType === 'FRACTIONAL' ? 128 : 1);
        if (!on) continue;
        const x = ipp[0] + iop[0] * c * ps[1] + iop[3] * r * ps[0];
        const y = ipp[1] + iop[1] * c * ps[1] + iop[4] * r * ps[0];
        const z = ipp[2] + iop[2] * c * ps[1] + iop[5] * r * ps[0];
        const i = Math.round((x - vol.origin[0]) / vol.spacing[0]), j = Math.round((y - vol.origin[1]) / vol.spacing[1]), k = Math.round((z - vol.origin[2]) / vol.spacing[2]);
        if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) {
          outside++;
          continue;
        }
        set.add(i + nx * (j + ny * k));
      }
  }
  if (outside) warnings.push(`${outside} pixel(s) do SEG fora do volume aberto.`);
  const structures: ImportedStructure[] = [];
  for (const [n, set] of perSeg) {
    if (!set.size) continue;
    const s = segs.get(n) ?? { name: `Segmento ${n}`, color: PALETTE[n % PALETTE.length] };
    structures.push({ name: s.name, color: s.color, voxels: Int32Array.from(set), source: 'SEG' });
  }
  return { kind: 'SEG', frameOfReferenceUID: ds.string('x00200052') ?? '', structures, warnings };
}

export function parseSegmentationObject(buf: ArrayBuffer, vol: Pick<Volume, 'dims' | 'spacing' | 'origin'>): ImportResult {
  const k = dicomKind(buf);
  if (k === 'RTSTRUCT') return parseRTSTRUCT(buf, vol);
  if (k === 'SEG') return parseSEG(buf, vol);
  throw new Error('O ficheiro não é um RTSTRUCT nem um DICOM SEG.');
}
