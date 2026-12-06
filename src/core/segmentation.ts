import { LABEL_AIR, LABEL_BONE, LABEL_FAT, LABEL_SKIN, LABEL_SOFT } from './labels';
import { gaussianBlur3D, otsuThreshold, percentile, type Dims, type Vec3, type Volume } from './volume';
import { distanceTransform } from './lineOps';

export interface SegParams {
  /** Intensidade abaixo da qual é ar (limite corpo/exterior). */
  bodyThreshold: number;
  /** Gordura: [fatLow, fatHigh]. Na RM T1 a gordura é hiperintensa. */
  fatLow: number;
  fatHigh: number;
  /** Osso: acima deste valor (TAC). Na RM vem desativado (Infinity). */
  boneThreshold: number;
  /** Espessura da pele (mm). */
  skinThicknessMm: number;
  /** Fecho morfológico para tapar narinas / boca ao definir o exterior (mm). */
  closingMm: number;
  /** Suavização prévia das intensidades (sigma em voxels). */
  preSmooth: number;
}

export function defaultSegParams(vol: Volume): SegParams {
  if (vol.modality === 'CT') {
    return {
      bodyThreshold: -400,
      fatLow: -200,
      fatHigh: -30,
      boneThreshold: 250,
      skinThicknessMm: 2.5,
      closingMm: 6,
      preSmooth: 0.7,
    };
  }
  // RM (ou outro): limiares relativos à distribuição de intensidades
  const otsu = otsuThreshold(vol.data);
  const p99 = percentile(vol.data, 99.5);
  return {
    bodyThreshold: otsu * 0.45,
    fatLow: otsu + 0.55 * (p99 - otsu),
    fatHigh: Number.POSITIVE_INFINITY,
    boneThreshold: Number.POSITIVE_INFINITY,
    skinThicknessMm: 2.5,
    closingMm: 6,
    preSmooth: 1.0,
  };
}

export interface SegResult {
  labels: Uint8Array;
  /** Profundidade a partir da superfície cutânea, em décimas de mm (0 = exterior). */
  depth: Uint16Array;
}


/**
 * Exterior definido corte axial a corte axial: inunda, em cada corte, a partir dos bordos desse corte.
 * Mais robusto do que em 3D quando o campo de visão corta o tórax ou os ombros (o ar "entraria" pelos
 * pulmões e subiria pela traqueia, que ficaria classificada como exterior).
 */
export function floodExterior2D(mask: Uint8Array, dims: Dims): Uint8Array {
  const [nx, ny, nz] = dims;
  const sl = nx * ny;
  const ext = new Uint8Array(nx * ny * nz);
  const q = new Int32Array(sl);
  for (let k = 0; k < nz; k++) {
    const base = k * sl;
    let t = 0;
    const seed = (p: number) => {
      if (!mask[base + p] && !ext[base + p]) {
        ext[base + p] = 1;
        q[t++] = p;
      }
    };
    for (let i = 0; i < nx; i++) {
      seed(i);
      seed(i + nx * (ny - 1));
    }
    for (let j = 0; j < ny; j++) {
      seed(nx * j);
      seed(nx - 1 + nx * j);
    }
    let h = 0;
    while (h < t) {
      const p = q[h++];
      const i = p % nx, j = (p - i) / nx;
      if (i > 0) seed(p - 1);
      if (i < nx - 1) seed(p + 1);
      if (j > 0) seed(p - nx);
      if (j < ny - 1) seed(p + nx);
    }
  }
  return ext;
}

/** Mantém apenas a maior componente conexa (6-conectividade). */
export function largestComponent(mask: Uint8Array, dims: Dims): Uint8Array {
  const [nx, ny, nz] = dims;
  const n = nx * ny * nz;
  const comp = new Int32Array(n);
  const queue = new Int32Array(n);
  let bestId = 0, bestSize = 0, id = 0;
  for (let s = 0; s < n; s++) {
    if (!mask[s] || comp[s]) continue;
    id++;
    let head = 0, tail = 0, size = 0;
    queue[tail++] = s;
    comp[s] = id;
    while (head < tail) {
      const p = queue[head++];
      size++;
      const i = p % nx;
      const j = ((p - i) / nx) % ny;
      const k = Math.floor(p / (nx * ny));
      if (i > 0 && mask[p - 1] && !comp[p - 1]) { comp[p - 1] = id; queue[tail++] = p - 1; }
      if (i < nx - 1 && mask[p + 1] && !comp[p + 1]) { comp[p + 1] = id; queue[tail++] = p + 1; }
      if (j > 0 && mask[p - nx] && !comp[p - nx]) { comp[p - nx] = id; queue[tail++] = p - nx; }
      if (j < ny - 1 && mask[p + nx] && !comp[p + nx]) { comp[p + nx] = id; queue[tail++] = p + nx; }
      const sl = nx * ny;
      if (k > 0 && mask[p - sl] && !comp[p - sl]) { comp[p - sl] = id; queue[tail++] = p - sl; }
      if (k < nz - 1 && mask[p + sl] && !comp[p + sl]) { comp[p + sl] = id; queue[tail++] = p + sl; }
    }
    if (size > bestSize) {
      bestSize = size;
      bestId = id;
    }
  }
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = comp[i] === bestId && bestId > 0 ? 1 : 0;
  return out;
}

/** Inunda a partir das faces laterais do volume pelos voxels com mask=0. Devolve 1 = exterior. */
export function floodExterior(mask: Uint8Array, dims: Dims): Uint8Array {
  const [nx, ny, nz] = dims;
  const n = nx * ny * nz;
  const ext = new Uint8Array(n);
  const queue = new Int32Array(n);
  let tail = 0;
  const seed = (p: number) => {
    if (!mask[p] && !ext[p]) {
      ext[p] = 1;
      queue[tail++] = p;
    }
  };
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++)
        // Só faces laterais: a traqueia/esófago saem pelo topo/fundo do volume e não são "exterior"
        if (i === 0 || j === 0 || i === nx - 1 || j === ny - 1) seed(i + nx * (j + ny * k));
  let head = 0;
  const sl = nx * ny;
  while (head < tail) {
    const p = queue[head++];
    const i = p % nx;
    const j = ((p - i) / nx) % ny;
    const k = Math.floor(p / sl);
    if (i > 0) seed(p - 1);
    if (i < nx - 1) seed(p + 1);
    if (j > 0) seed(p - nx);
    if (j < ny - 1) seed(p + nx);
    if (k > 0) seed(p - sl);
    if (k < nz - 1) seed(p + sl);
  }
  return ext;
}

/**
 * Transformada de distância por chanfro 3D (3x3x3), em mm.
 * Distância de cada voxel ao voxel "semente" (seed=1) mais próximo.
 */
/**
 * Distância chanfrada (mm) às sementes. Com `maxDist` finito, calcula só na caixa das sementes
 * alargada de `maxDist` (o resultado é idêntico: fora dela a distância já é ≥ maxDist), o que torna
 * margens e anéis pequenos muito mais rápidos em volumes grandes.
 */
export function chamferDistance(seed: Uint8Array, dims: Dims, spacing: Vec3, maxDist = Infinity): Float32Array {
  if (Number.isFinite(maxDist)) {
    const [nx, ny, nz] = dims;
    let x0 = nx, y0 = ny, z0 = nz, x1 = -1, y1 = -1, z1 = -1;
    let p = 0;
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++, p++)
          if (seed[p]) {
            if (i < x0) x0 = i;
            if (i > x1) x1 = i;
            if (j < y0) y0 = j;
            if (j > y1) y1 = j;
            if (k < z0) z0 = k;
            if (k > z1) z1 = k;
          }
    const n = nx * ny * nz;
    if (x1 < 0) return new Float32Array(n).fill(maxDist);
    const m = [0, 1, 2].map((a) => Math.ceil(maxDist / spacing[a]) + 1);
    const lo = [Math.max(0, x0 - m[0]), Math.max(0, y0 - m[1]), Math.max(0, z0 - m[2])];
    const hi = [Math.min(nx - 1, x1 + m[0]), Math.min(ny - 1, y1 + m[1]), Math.min(nz - 1, z1 + m[2])];
    const cd: Dims = [hi[0] - lo[0] + 1, hi[1] - lo[1] + 1, hi[2] - lo[2] + 1];
    if (cd[0] * cd[1] * cd[2] < n * 0.7) {
      const sub = new Uint8Array(cd[0] * cd[1] * cd[2]);
      for (let k = 0; k < cd[2]; k++)
        for (let j = 0; j < cd[1]; j++) {
          const src = lo[0] + nx * (lo[1] + j + ny * (lo[2] + k));
          sub.set(seed.subarray(src, src + cd[0]), cd[0] * (j + cd[1] * k));
        }
      const ds = chamferFull(sub, cd, spacing, maxDist);
      const out = new Float32Array(n).fill(maxDist);
      for (let k = 0; k < cd[2]; k++)
        for (let j = 0; j < cd[1]; j++) {
          const dst = lo[0] + nx * (lo[1] + j + ny * (lo[2] + k));
          out.set(ds.subarray(cd[0] * (j + cd[1] * k), cd[0] * (j + cd[1] * k) + cd[0]), dst);
        }
      return out;
    }
  }
  return chamferFull(seed, dims, spacing, maxDist);
}

function chamferFull(seed: Uint8Array, dims: Dims, spacing: Vec3, maxDist: number): Float32Array {
  const [nx, ny, nz] = dims;
  const n = nx * ny * nz;
  const d = new Float32Array(n);
  const INF = 1e9;
  for (let i = 0; i < n; i++) d[i] = seed[i] ? 0 : INF;
  // vizinhos "anteriores" na ordem raster
  const offs: { dx: number; dy: number; dz: number; w: number; o: number }[] = [];
  for (let dz = -1; dz <= 0; dz++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (dz === 0 && (dy > 0 || (dy === 0 && dx >= 0))) continue;
        const w = Math.hypot(dx * spacing[0], dy * spacing[1], dz * spacing[2]);
        offs.push({ dx, dy, dz, w, o: dx + nx * (dy + ny * dz) });
      }
  // passagem direta
  let p = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, p++) {
        let best = d[p];
        if (best === 0) continue;
        for (let q = 0; q < offs.length; q++) {
          const f = offs[q];
          const ii = i + f.dx, jj = j + f.dy, kk = k + f.dz;
          if (ii < 0 || ii >= nx || jj < 0 || jj >= ny || kk < 0) continue;
          const c = d[p + f.o] + f.w;
          if (c < best) best = c;
        }
        d[p] = best;
      }
  // passagem inversa
  p = n - 1;
  for (let k = nz - 1; k >= 0; k--)
    for (let j = ny - 1; j >= 0; j--)
      for (let i = nx - 1; i >= 0; i--, p--) {
        let best = d[p];
        if (best === 0) continue;
        for (let q = 0; q < offs.length; q++) {
          const f = offs[q];
          const ii = i - f.dx, jj = j - f.dy, kk = k - f.dz;
          if (ii < 0 || ii >= nx || jj < 0 || jj >= ny || kk >= nz) continue;
          const c = d[p - f.o] + f.w;
          if (c < best) best = c;
        }
        d[p] = best;
      }
  if (maxDist < Infinity) for (let i = 0; i < n; i++) if (d[i] > maxDist) d[i] = maxDist;
  return d;
}

export type Progress = (msg: string) => void;

/**
 * Segmentação por planos anatómicos:
 *  1. Corpo = maior componente acima do limiar de ar (remove mesa, ruído).
 *  2. Fecho morfológico → exterior por inundação (narinas e boca não "abrem" o corpo).
 *  3. Mapa de profundidade a partir da pele.
 *  4. Classificação: via aérea, pele (casca), osso, gordura, músculo/partes moles.
 */
export function segment(vol: Volume, params: SegParams, progress: Progress = () => {}): SegResult {
  const it = segmentSteps(vol, params, progress);
  let r = it.next();
  while (!r.done) r = it.next(runSegOpSync(r.value, vol));
  return r.value;
}

/** Operações pesadas pedidas pela segmentação (podem ser feitas em paralelo por quem a conduz). */
export type SegOp = { op: 'blur'; data: Float32Array; sigma: number } | { op: 'dist'; seed: Uint8Array; maxDist: number };

export function runSegOpSync(o: SegOp, vol: Volume): Float32Array {
  return o.op === 'blur' ? gaussianBlur3D(o.data, vol.dims, o.sigma) : distanceTransform(o.seed, vol.dims, vol.spacing, o.maxDist);
}

/** Versão assíncrona: as operações pesadas são entregues a `run` (ex.: um conjunto de processos). */
export async function segmentAsync(vol: Volume, params: SegParams, progress: Progress, run: (o: SegOp) => Promise<Float32Array>): Promise<SegResult> {
  const it = segmentSteps(vol, params, progress);
  let r = it.next();
  while (!r.done) r = it.next(await run(r.value));
  return r.value;
}

function* segmentSteps(vol: Volume, params: SegParams, progress: Progress): Generator<SegOp, SegResult, Float32Array> {
  const { dims } = vol;
  const n = dims[0] * dims[1] * dims[2];
  progress('A suavizar intensidades…');
  const v = params.preSmooth > 0 ? yield { op: 'blur', data: vol.data, sigma: params.preSmooth } : vol.data;

  progress('A identificar o contorno corporal…');
  const raw = new Uint8Array(n);
  for (let i = 0; i < n; i++) raw[i] = v[i] >= params.bodyThreshold ? 1 : 0;
  const body0 = largestComponent(raw, dims);

  let closed = body0;
  if (params.closingMm > 0) {
    progress('Fecho morfológico (narinas, boca)…');
    const r = params.closingMm;
    const dBody = yield { op: 'dist', seed: body0, maxDist: r + 2 };
    const dil = new Uint8Array(n);
    for (let i = 0; i < n; i++) dil[i] = dBody[i] <= r ? 1 : 0;
    // Fora do volume conta como "não dilatado": semeia também as faces do volume fora do corpo,
    // senão o fecho "cola" o corpo aos limites (ex.: ar acima do vértex vira interior).
    const notDil = new Uint8Array(n);
    const [nx, ny, nz] = dims;
    let q = 0;
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++, q++) {
          const border = i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1;
          notDil[q] = !dil[q] || (border && !body0[q]) ? 1 : 0;
        }
    const dOut = yield { op: 'dist', seed: notDil, maxDist: r + 2 };
    closed = new Uint8Array(n);
    for (let i = 0; i < n; i++) closed[i] = dOut[i] > r ? 1 : body0[i];
  }

  progress('A determinar o exterior…');
  // exterior = ar ligado ao bordo em 3D E também em cada corte axial (evita que a traqueia/pulmões
  // fiquem "exteriores" quando o campo de visão corta o tórax)
  const ext3 = floodExterior(closed, dims);
  const ext2 = floodExterior2D(closed, dims);
  const ext = new Uint8Array(n);
  for (let i = 0; i < n; i++) ext[i] = ext3[i] & ext2[i];

  progress('Mapa de profundidade a partir da pele…');
  const dSkin = yield { op: 'dist', seed: ext, maxDist: Infinity };
  const depth = new Uint16Array(n);
  for (let i = 0; i < n; i++) depth[i] = Math.min(65535, Math.round(dSkin[i] * 10));

  progress('A classificar tecidos…');
  const labels = new Uint8Array(n);
  const skinT = params.skinThicknessMm;
  for (let i = 0; i < n; i++) {
    if (ext[i]) continue;
    const x = v[i];
    if (x < params.bodyThreshold) {
      labels[i] = LABEL_AIR;
    } else if (dSkin[i] <= skinT) {
      labels[i] = LABEL_SKIN;
    } else if (x >= params.boneThreshold) {
      labels[i] = LABEL_BONE;
    } else if (x >= params.fatLow && x <= params.fatHigh) {
      labels[i] = LABEL_FAT;
    } else if (x < params.fatLow && vol.modality === 'CT') {
      // volume parcial ar/gordura
      labels[i] = LABEL_FAT;
    } else {
      labels[i] = LABEL_SOFT;
    }
  }
  return { labels, depth };
}
