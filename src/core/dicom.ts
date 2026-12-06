import * as dicomParserNs from 'dicom-parser';
import type { DataSet } from 'dicom-parser';

// O pacote é UMD/CommonJS: consoante o bundler, as funções estão no namespace ou em .default
const dicomParser: typeof dicomParserNs = ((dicomParserNs as any).default ?? dicomParserNs) as typeof dicomParserNs;
import type { Modality, Vec3, Volume } from './volume';
import { decodeFrame, SUPPORTED_COMPRESSED_TS, UNCOMPRESSED_TS } from './codecs';

export interface DicomSlice {
  seriesUID: string;
  seriesDescription: string;
  modality: string;
  rows: number;
  cols: number;
  /** [espaçamento entre linhas, espaçamento entre colunas] (mm). */
  pixelSpacing: [number, number];
  ipp: Vec3;
  /** Direção de i crescente (ao longo de uma linha) e de j crescente (ao longo de uma coluna). */
  rowDir: Vec3;
  colDir: Vec3;
  instanceNumber: number;
  pixels: Float32Array; // já com rescale slope/intercept
  /** identificadores para exportar objetos DICOM derivados (SEG, RTSTRUCT) ligados ao exame original */
  ref?: DicomRef;
  /** PET: dados para o SUV */
  pet?: import('./fusion').PetInfo;
}

/** Módulos de doente/estudo/série e identificadores da instância (para objetos derivados). */
export interface DicomRef {
  sopClassUID: string;
  sopInstanceUID: string;
  studyUID: string;
  frameOfReferenceUID: string;
  patientName: string;
  patientID: string;
  patientBirthDate: string;
  patientSex: string;
  studyDate: string;
  studyTime: string;
  studyID: string;
  accessionNumber: string;
  referringPhysician: string;
  studyDescription: string;
}

/** Referências de uma série carregada (para o SEG/RTSTRUCT e o PACS). */
export interface SeriesRefs {
  seriesUID: string;
  modality: string;
  study: Omit<DicomRef, 'sopClassUID' | 'sopInstanceUID'>;
  instances: { sopClassUID: string; sopInstanceUID: string; z: number }[];
  /** tamanho do píxel da aquisição (mm) */
  pixelMm?: number;
}

export function seriesRefs(slices: DicomSlice[]): SeriesRefs | null {
  const withRef = slices.filter((s) => s.ref?.sopInstanceUID);
  if (!withRef.length) return null;
  const { sopClassUID: _c, sopInstanceUID: _i, ...study } = withRef[0].ref!;
  return {
    seriesUID: withRef[0].seriesUID,
    modality: withRef[0].modality,
    study,
    instances: withRef.map((s) => ({ sopClassUID: s.ref!.sopClassUID, sopInstanceUID: s.ref!.sopInstanceUID, z: s.ipp[2] })),
    pixelMm: Math.min(...withRef[0].pixelSpacing),
  };
}

export interface SeriesSummary {
  uid: string;
  description: string;
  modality: string;
  count: number;
}

function numbers(ds: DataSet, tag: string, n: number): number[] | null {
  const s = ds.string(tag);
  if (!s) return null;
  const parts = s.split('\\').map(Number);
  if (parts.length < n || parts.some((x) => !Number.isFinite(x))) return null;
  return parts;
}

/**
 * Lê um ficheiro DICOM (não comprimido ou comprimido: RLE, JPEG Lossless, JPEG baseline,
 * JPEG-LS, JPEG 2000). Devolve null se não for uma imagem utilizável.
 */
export async function parseDicomSlice(buf: ArrayBuffer): Promise<DicomSlice | null> {
  return (await parseDicomFile(buf))[0] ?? null;
}

/** Item (0,0) de uma sequência de grupos funcionais, se existir. */
const fg = (ds: DataSet | undefined, tag: string): DataSet | undefined => ds?.elements[tag]?.items?.[0]?.dataSet;

/**
 * Lê um ficheiro DICOM de imagem: um corte, ou todos os frames de um multi-frame (Enhanced CT/MR/PET,
 * ou multi-frame clássico com GridFrameOffsetVector), cada um com a sua posição.
 */
export async function parseDicomFile(buf: ArrayBuffer): Promise<DicomSlice[]> {
  const bytes = new Uint8Array(buf);
  let ds: DataSet;
  try {
    ds = dicomParser.parseDicom(bytes);
  } catch {
    return [];
  }
  const pixEl = ds.elements.x7fe00010;
  if (!pixEl) return [];
  const ts = ds.string('x00020010') ?? '1.2.840.10008.1.2';
  if (!UNCOMPRESSED_TS.has(ts) && !SUPPORTED_COMPRESSED_TS.has(ts)) {
    throw new Error(`Sintaxe de transferência ${ts} não suportada. Converta para DICOM não comprimido (ex.: "gdcmconv --raw").`);
  }
  const modality = ds.string('x00080060') ?? 'OT';
  if (modality === 'SEG' || modality === 'RTDOSE') return [];
  const littleEndian = ts !== '1.2.840.10008.1.2.2';
  const rows = ds.uint16('x00280010') ?? 0;
  const cols = ds.uint16('x00280011') ?? 0;
  const spp = ds.uint16('x00280002') ?? 1;
  if (!rows || !cols || spp !== 1) return [];
  const nFrames = Math.max(1, ds.intString('x00280008') ?? 1);
  const shared = fg(ds, 'x52009229');
  const perFrame = ds.elements.x52009230?.items ?? [];
  const bits = ds.uint16('x00280100') ?? 16;
  const signed = (ds.uint16('x00280103') ?? 0) === 1;
  const n = rows * cols;

  // geometria e rescale de cada frame (grupos funcionais por frame → partilhados → nível superior)
  const gridOffsets = nFrames > 1 && !perFrame.length ? (ds.string('x3004000c') ?? '').split('\\').filter(Boolean).map(Number) : [];
  const geom = (f: number) => {
    const pf = perFrame[f]?.dataSet;
    const pick = (seq: string, tag: string, k: number) => {
      for (const src of [fg(pf, seq), fg(shared, seq)]) {
        const v = src ? numbers(src, tag, k) : null;
        if (v) return v;
      }
      return numbers(ds, tag, k);
    };
    let ipp = pick('x00209113', 'x00200032', 3);
    const iop = pick('x00209116', 'x00200037', 6);
    const ps = pick('x00289110', 'x00280030', 2) ?? numbers(ds, 'x00181164', 2) ?? [1, 1];
    const resc = (tag: string, dflt: number) => {
      for (const src of [fg(pf, 'x00289145'), fg(shared, 'x00289145'), ds]) {
        const v = src?.floatString(tag);
        if (v !== undefined && Number.isFinite(v)) return v;
      }
      return dflt;
    };
    if (ipp && iop && gridOffsets.length > f) {
      const nrm = [iop[1] * iop[5] - iop[2] * iop[4], iop[2] * iop[3] - iop[0] * iop[5], iop[0] * iop[4] - iop[1] * iop[3]];
      ipp = [ipp[0] + nrm[0] * gridOffsets[f], ipp[1] + nrm[1] * gridOffsets[f], ipp[2] + nrm[2] * gridOffsets[f]];
    }
    return { ipp, iop, ps, slope: resc('x00281053', 1), intercept: resc('x00281052', 0) };
  };

  // dados de cada frame
  const frameData = async (f: number): Promise<Float32Array | null> => {
    if (UNCOMPRESSED_TS.has(ts)) {
      const bpp = bits / 8;
      const off = pixEl.dataOffset + f * n * bpp;
      if (![8, 16, 32].includes(bits) || off + n * bpp > bytes.length) return null;
      const view = new DataView(bytes.buffer, bytes.byteOffset + off, n * bpp);
      const px = new Float32Array(n);
      if (bits === 16) for (let i = 0; i < n; i++) px[i] = signed ? view.getInt16(i * 2, littleEndian) : view.getUint16(i * 2, littleEndian);
      else if (bits === 8) for (let i = 0; i < n; i++) px[i] = signed ? view.getInt8(i) : view.getUint8(i);
      else for (let i = 0; i < n; i++) px[i] = signed ? view.getInt32(i * 4, littleEndian) : view.getUint32(i * 4, littleEndian);
      return px;
    }
    if (!pixEl.encapsulatedPixelData || !pixEl.fragments?.length) return null;
    let frame: Uint8Array;
    if (nFrames === 1) frame = dicomParser.readEncapsulatedPixelDataFromFragments(ds, pixEl, 0, pixEl.fragments.length) as Uint8Array;
    else if (pixEl.basicOffsetTable?.length) frame = dicomParser.readEncapsulatedImageFrame(ds, pixEl, f) as Uint8Array;
    else if (pixEl.fragments.length === nFrames) frame = dicomParser.readEncapsulatedPixelDataFromFragments(ds, pixEl, f, 1) as Uint8Array;
    else frame = dicomParser.readEncapsulatedImageFrame(ds, pixEl, f, dicomParser.createJPEGBasicOffsetTable(ds, pixEl)) as Uint8Array;
    return decodeFrame(ts, frame, { rows, cols, bitsAllocated: bits, signed });
  };

  const ref: DicomRef = {
    sopClassUID: ds.string('x00080016') ?? '',
    sopInstanceUID: ds.string('x00080018') ?? '',
    studyUID: ds.string('x0020000d') ?? '',
    frameOfReferenceUID: ds.string('x00200052') ?? '',
    patientName: ds.string('x00100010') ?? '',
    patientID: ds.string('x00100020') ?? '',
    patientBirthDate: ds.string('x00100030') ?? '',
    patientSex: ds.string('x00100040') ?? '',
    studyDate: ds.string('x00080020') ?? '',
    studyTime: ds.string('x00080030') ?? '',
    studyID: ds.string('x00200010') ?? '',
    accessionNumber: ds.string('x00080050') ?? '',
    referringPhysician: ds.string('x00080090') ?? '',
    studyDescription: ds.string('x00081030') ?? '',
  };
  const out: DicomSlice[] = [];
  const inst = ds.intString('x00200013') ?? 0;
  for (let f = 0; f < nFrames; f++) {
    const g = geom(f);
    if (!g.ipp || !g.iop) {
      if (f === 0) return [];
      continue;
    }
    const pixels = await frameData(f);
    if (!pixels) continue;
    if (g.slope !== 1 || g.intercept !== 0) for (let i = 0; i < n; i++) pixels[i] = pixels[i] * g.slope + g.intercept;
    out.push({
      seriesUID: ds.string('x0020000e') ?? 'desconhecida',
      seriesDescription: ds.string('x0008103e') ?? '',
      modality,
      rows,
      cols,
      pixelSpacing: [g.ps[0], g.ps[1]],
      ipp: [g.ipp[0], g.ipp[1], g.ipp[2]],
      rowDir: [g.iop[0], g.iop[1], g.iop[2]],
      colDir: [g.iop[3], g.iop[4], g.iop[5]],
      instanceNumber: nFrames > 1 ? inst * 10000 + f + 1 : inst,
      pixels,
      pet: modality === 'PT' ? petInfo(ds) : undefined,
      ref,
    });
  }
  return out;
}

function petInfo(ds: DataSet): import('./fusion').PetInfo {
  const rp = ds.elements.x00540016?.items?.[0]?.dataSet;
  const t = (x?: string) => {
    if (!x) return NaN;
    const v = x.replace(/:/g, '').trim();
    return Number(v.slice(0, 2)) * 3600 + Number(v.slice(2, 4) || 0) * 60 + Number(v.slice(4) || 0);
  };
  const start = rp?.string('x00181078'); // data/hora completas
  return {
    units: ds.string('x00541001') ?? '',
    weightKg: ds.floatString('x00101030') ?? 0,
    injectedBq: rp?.floatString('x00181074') ?? 0,
    halfLifeS: rp?.floatString('x00181075') ?? 0,
    injectionTime: start ? t(start.slice(8)) : t(rp?.string('x00181072')),
    seriesTime: t(ds.string('x00080031') ?? ds.string('x00080032')),
    decayCorrection: ds.string('x00541102') ?? '',
  };
}

export function summarizeSeries(slices: DicomSlice[]): SeriesSummary[] {
  const map = new Map<string, SeriesSummary>();
  for (const s of slices) {
    const e = map.get(s.seriesUID);
    if (e) e.count++;
    else map.set(s.seriesUID, { uid: s.seriesUID, description: s.seriesDescription, modality: s.modality, count: 1 });
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export interface SeriesSampler {
  /** intensidade no ponto LPS (mm), interpolação bilinear no corte e linear entre cortes */
  sample: (x: number, y: number, z: number) => number;
  lo: Vec3;
  hi: Vec3;
  fill: number;
  native: number;
  modality: Modality;
  description: string;
  sliceCount: number;
  /** distância média entre cortes (mm) */
  sliceSpacing: number;
}

export interface SamplerOptions {
  /** entre cortes: vizinho mais próximo (como o nnU-Net em séries anisotrópicas) em vez de linear */
  nearestBetweenSlices?: boolean;
  /** no plano do corte: B-spline cúbica (ordem 3, como o nnU-Net) em vez de bilinear */
  cubicInPlane?: boolean;
}

/**
 * Amostrador contínuo de uma série (cada corte com a sua própria origem: suporta gantry tilt).
 * Usado para construir o volume de trabalho e, sem perda de resolução, a entrada dos modelos de IA.
 */
export function makeSeriesSampler(input: DicomSlice[], opts: SamplerOptions = {}): SeriesSampler {
  if (input.length < 2) throw new Error('São necessários pelo menos 2 cortes na série.');
  const ref = input[0];
  const normal = cross(ref.rowDir, ref.colDir);
  const sorted = input
    .filter((s) => s.rows === ref.rows && s.cols === ref.cols)
    .map((s) => ({ s, d: dot(s.ipp, normal) }))
    .sort((a, b) => a.d - b.d);
  // remove posições duplicadas (ex.: múltiplos ecos)
  const slices: { s: DicomSlice; d: number }[] = [];
  for (const e of sorted) if (!slices.length || Math.abs(e.d - slices[slices.length - 1].d) > 1e-3) slices.push(e);
  if (slices.length < 2) throw new Error('A série não tem cortes em posições distintas.');

  const { rows, cols } = ref;
  const [psRow, psCol] = ref.pixelSpacing;
  const corners: Vec3[] = [];
  for (const e of [slices[0], slices[slices.length - 1]])
    for (const r of [0, rows - 1])
      for (const c of [0, cols - 1]) {
        const s = e.s;
        corners.push([
          s.ipp[0] + s.rowDir[0] * c * psCol + s.colDir[0] * r * psRow,
          s.ipp[1] + s.rowDir[1] * c * psCol + s.colDir[1] * r * psRow,
          s.ipp[2] + s.rowDir[2] * c * psCol + s.colDir[2] * r * psRow,
        ]);
      }
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of corners)
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], p[a]);
      hi[a] = Math.max(hi[a], p[a]);
    }
  const modality: Modality = ref.modality === 'CT' ? 'CT' : ref.modality === 'MR' ? 'MR' : 'OT';
  const fill = modality === 'CT' ? -1024 : 0;
  const pos = slices.map((e) => e.d);
  const nS = slices.length;

  // coeficientes B-spline (pré-filtro recursivo, como scipy.ndimage com order=3) por corte, sob pedido
  const coefCache = new Map<DicomSlice, Float32Array>();
  const coefs = (sl: DicomSlice): Float32Array => {
    let c = coefCache.get(sl);
    if (c) return c;
    c = Float32Array.from(sl.pixels);
    const z1 = Math.sqrt(3) - 2;
    const line = (get: (i: number) => number, set: (i: number, v: number) => void, n: number) => {
      const g = 6;
      // condição inicial (espelho), causal e anticausal
      let sum = get(0), zn = z1;
      for (let i = 1; i < Math.min(n, 30); i++, zn *= z1) sum += zn * get(i);
      set(0, sum * g);
      for (let i = 1; i < n; i++) set(i, get(i) * g + z1 * get(i - 1));
      set(n - 1, (z1 / (z1 * z1 - 1)) * (get(n - 1) + z1 * get(n - 2)));
      for (let i = n - 2; i >= 0; i--) set(i, z1 * (get(i + 1) - get(i)));
    };
    for (let r = 0; r < rows; r++) line((i) => c![r * cols + i], (i, v) => (c![r * cols + i] = v), cols);
    for (let col = 0; col < cols; col++) line((i) => c![i * cols + col], (i, v) => (c![i * cols + col] = v), rows);
    coefCache.set(sl, c);
    return c;
  };
  const bsp = (t: number): number[] => {
    const t2 = t * t, t3 = t2 * t;
    return [(1 - t) ** 3 / 6, (3 * t3 - 6 * t2 + 4) / 6, (-3 * t3 + 3 * t2 + 3 * t + 1) / 6, t3 / 6];
  };

  const sampleSlice = (sl: DicomSlice, px: number, py: number, pz: number): number => {
    if (opts.cubicInPlane) {
      const dx = px - sl.ipp[0], dy = py - sl.ipp[1], dz = pz - sl.ipp[2];
      const c = (dx * sl.rowDir[0] + dy * sl.rowDir[1] + dz * sl.rowDir[2]) / psCol;
      const r = (dx * sl.colDir[0] + dy * sl.colDir[1] + dz * sl.colDir[2]) / psRow;
      if (c < -0.5 || r < -0.5 || c > cols - 0.5 || r > rows - 0.5) return fill;
      const cf = coefs(sl);
      const c0 = Math.floor(c), r0 = Math.floor(r);
      const wc = bsp(c - c0), wr = bsp(r - r0);
      let v = 0;
      for (let a = 0; a < 4; a++) {
        let rr = r0 - 1 + a;
        rr = rr < 0 ? -rr : rr >= rows ? 2 * rows - 2 - rr : rr;
        let acc = 0;
        for (let b = 0; b < 4; b++) {
          let cc = c0 - 1 + b;
          cc = cc < 0 ? -cc : cc >= cols ? 2 * cols - 2 - cc : cc;
          acc += wc[b] * cf[rr * cols + cc];
        }
        v += wr[a] * acc;
      }
      return v;
    }
    const dx = px - sl.ipp[0], dy = py - sl.ipp[1], dz = pz - sl.ipp[2];
    const c = (dx * sl.rowDir[0] + dy * sl.rowDir[1] + dz * sl.rowDir[2]) / psCol;
    const r = (dx * sl.colDir[0] + dy * sl.colDir[1] + dz * sl.colDir[2]) / psRow;
    if (c < -0.5 || r < -0.5 || c > cols - 0.5 || r > rows - 0.5) return fill;
    const c0 = Math.max(0, Math.min(cols - 2, Math.floor(c)));
    const r0 = Math.max(0, Math.min(rows - 2, Math.floor(r)));
    const fc = Math.max(0, Math.min(1, c - c0)), fr = Math.max(0, Math.min(1, r - r0));
    const px0 = sl.pixels;
    const i00 = r0 * cols + c0;
    const a = px0[i00] * (1 - fc) + px0[i00 + 1] * fc;
    const b = px0[i00 + cols] * (1 - fc) + px0[i00 + cols + 1] * fc;
    return a * (1 - fr) + b * fr;
  };

  const sample = (x: number, y: number, z: number): number => {
    const d = x * normal[0] + y * normal[1] + z * normal[2];
    if (d < pos[0] - 1e-6 || d > pos[nS - 1] + 1e-6) return fill;
    let a = 0, b = nS - 1;
    while (b - a > 1) {
      const m = (a + b) >> 1;
      if (pos[m] <= d) a = m;
      else b = m;
    }
    const span = pos[b] - pos[a];
    const f = span > 0 ? Math.max(0, Math.min(1, (d - pos[a]) / span)) : 0;
    if (opts.nearestBetweenSlices) return sampleSlice(slices[f < 0.5 ? a : b].s, x, y, z);
    const va = sampleSlice(slices[a].s, x, y, z);
    return f < 1e-6 ? va : va * (1 - f) + sampleSlice(slices[b].s, x, y, z) * f;
  };

  return {
    sample, lo, hi, fill, modality,
    native: Math.min(psRow, psCol),
    description: `${ref.modality} – ${ref.seriesDescription || 'série'} (${slices.length} cortes)`,
    sliceCount: slices.length,
    sliceSpacing: (pos[nS - 1] - pos[0]) / (nS - 1),
  };
}

/**
 * Constrói um volume isotrópico alinhado com LPS a partir de uma série.
 * maxVoxels limita a resolução de trabalho.
 */
export function buildVolumeFromSlices(input: DicomSlice[], maxVoxels = 16e6, progress: (m: string) => void = () => {}): Volume {
  const sm = makeSeriesSampler(input);
  const { lo, hi } = sm;
  const ext = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const physVol = Math.max(1, ext[0]) * Math.max(1, ext[1]) * Math.max(1, ext[2]);
  const s = Math.max(sm.native, Math.cbrt(physVol / maxVoxels));
  const dims: [number, number, number] = [
    Math.max(2, Math.floor(ext[0] / s) + 1),
    Math.max(2, Math.floor(ext[1] / s) + 1),
    Math.max(2, Math.floor(ext[2] / s) + 1),
  ];
  const data = new Float32Array(dims[0] * dims[1] * dims[2]);
  let p = 0;
  for (let k = 0; k < dims[2]; k++) {
    if (k % 20 === 0) progress(`A reconstruir volume… ${Math.round((100 * k) / dims[2])}%`);
    const z = lo[2] + k * s;
    for (let j = 0; j < dims[1]; j++) {
      const y = lo[1] + j * s;
      for (let i = 0; i < dims[0]; i++, p++) data[p] = sm.sample(lo[0] + i * s, y, z);
    }
  }
  return { dims, spacing: [s, s, s], origin: lo, data, modality: sm.modality, description: sm.description };
}
