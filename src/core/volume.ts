/**
 * Volume regular alinhado com o referencial do doente LPS
 * (x → Esquerda, y → Posterior, z → Superior), em milímetros.
 */
export type Vec3 = [number, number, number];
export type Dims = [number, number, number];
export type Modality = 'CT' | 'MR' | 'OT';

export interface Volume {
  dims: Dims;
  /** Espaçamento entre voxels (mm). */
  spacing: Vec3;
  /** Posição LPS (mm) do voxel (0,0,0). */
  origin: Vec3;
  /** Intensidades (HU na TAC). Índice = i + nx*(j + ny*k). */
  data: Float32Array;
  modality: Modality;
  description: string;
}

export function voxelCount(d: Dims): number {
  return d[0] * d[1] * d[2];
}

export function indexToWorld(v: Pick<Volume, 'origin' | 'spacing'>, i: number, j: number, k: number): Vec3 {
  return [v.origin[0] + i * v.spacing[0], v.origin[1] + j * v.spacing[1], v.origin[2] + k * v.spacing[2]];
}

export function worldToContinuousIndex(v: Pick<Volume, 'origin' | 'spacing'>, p: Vec3): Vec3 {
  return [(p[0] - v.origin[0]) / v.spacing[0], (p[1] - v.origin[1]) / v.spacing[1], (p[2] - v.origin[2]) / v.spacing[2]];
}

/** Desfoque gaussiano separável 3D. Devolve um novo array. */
export function gaussianBlur3D(src: Float32Array, dims: Dims, sigma: number): Float32Array {
  if (sigma <= 0) return src.slice();
  const radius = Math.max(1, Math.ceil(sigma * 2.5));
  const kernel = new Float32Array(2 * radius + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = w;
    sum += w;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;

  const [nx, ny, nz] = dims;
  let a = src.slice();
  let b = new Float32Array(a.length);
  const strides = [1, nx, nx * ny];
  const sizes = [nx, ny, nz];
  for (let axis = 0; axis < 3; axis++) {
    const stride = strides[axis];
    const n = sizes[axis];
    const line = new Float32Array(n);
    // Percorre todas as linhas ao longo deste eixo
    const others = [0, 1, 2].filter((x) => x !== axis);
    const n1 = sizes[others[0]];
    const n2 = sizes[others[1]];
    const s1 = strides[others[0]];
    const s2 = strides[others[1]];
    for (let q = 0; q < n2; q++) {
      for (let p = 0; p < n1; p++) {
        const base = p * s1 + q * s2;
        let lo = Infinity, hi = -Infinity;
        for (let t = 0; t < n; t++) {
          const v = (line[t] = a[base + t * stride]);
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        // linha constante (a maior parte de uma máscara binária): o desfoque não a altera
        if (lo === hi) {
          for (let t = 0; t < n; t++) b[base + t * stride] = lo;
          continue;
        }
        const t0 = Math.min(radius, n), t1 = Math.max(t0, n - radius);
        for (let t = 0; t < n; t++) {
          let acc = 0;
          if (t >= t0 && t < t1) {
            // interior: sem verificação dos limites
            for (let r = -radius, k = 0; r <= radius; r++, k++) acc += line[t + r] * kernel[k];
          } else
            for (let r = -radius; r <= radius; r++) {
              let tt = t + r;
              if (tt < 0) tt = 0;
              else if (tt >= n) tt = n - 1;
              acc += line[tt] * kernel[r + radius];
            }
          b[base + t * stride] = acc;
        }
      }
    }
    const tmp = a;
    a = b;
    b = tmp;
  }
  return a;
}

export interface BBox {
  min: Vec3;
  max: Vec3; // inclusivo
}

/** Caixa envolvente (índices) dos voxels com label = id; null se vazio. */
export function labelBBox(labels: Uint8Array, dims: Dims, id: number): BBox | null {
  const [nx, ny, nz] = dims;
  let x0 = nx, y0 = ny, z0 = nz, x1 = -1, y1 = -1, z1 = -1;
  let idx = 0;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++, idx++) {
        if (labels[idx] === id) {
          if (i < x0) x0 = i;
          if (i > x1) x1 = i;
          if (j < y0) y0 = j;
          if (j > y1) y1 = j;
          if (k < z0) z0 = k;
          if (k > z1) z1 = k;
        }
      }
    }
  }
  if (x1 < 0) return null;
  return { min: [x0, y0, z0], max: [x1, y1, z1] };
}

/** Percentil aproximado (histograma) de uma amostra dos dados. */
export function percentile(data: Float32Array, p: number): number {
  const step = Math.max(1, Math.floor(data.length / 200000));
  const sample: number[] = [];
  for (let i = 0; i < data.length; i += step) sample.push(data[i]);
  sample.sort((x, y) => x - y);
  const idx = Math.min(sample.length - 1, Math.max(0, Math.round((p / 100) * (sample.length - 1))));
  return sample[idx];
}

/** Limiar de Otsu sobre uma amostra dos dados. */
export function otsuThreshold(data: Float32Array, bins = 256): number {
  const lo = percentile(data, 0.5);
  const hi = percentile(data, 99.5);
  if (hi <= lo) return lo;
  const hist = new Float64Array(bins);
  const step = Math.max(1, Math.floor(data.length / 500000));
  let total = 0;
  for (let i = 0; i < data.length; i += step) {
    const v = data[i];
    let b = Math.floor(((v - lo) / (hi - lo)) * (bins - 1));
    if (b < 0) b = 0;
    else if (b >= bins) b = bins - 1;
    hist[b]++;
    total++;
  }
  let sumAll = 0;
  for (let i = 0; i < bins; i++) sumAll += i * hist[i];
  let sumB = 0, wB = 0, best = 0, bestT = 0;
  for (let t = 0; t < bins; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      bestT = t;
    }
  }
  return lo + ((bestT + 0.5) / bins) * (hi - lo);
}
