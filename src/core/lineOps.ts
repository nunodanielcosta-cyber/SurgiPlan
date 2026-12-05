/**
 * Operações 3D separáveis, linha a linha: cada passagem trata as linhas ao longo de um eixo de forma
 * independente, por isso pode ser repartida por vários processos (memória partilhada).
 *
 *  - Distância euclidiana exata (Felzenszwalb & Huttenlocher), com espaçamento anisotrópico.
 *  - Desfoque gaussiano.
 */
import type { Dims, Vec3 } from './volume';

type F32 = Float32Array;
/** "infinito" finito (Infinity daria NaN nas interseções das parábolas) */
export const EDT_INF = 1e20;

/** Número de linhas ao longo de um eixo. */
export function lineCount(dims: Dims, axis: number): number {
  return (dims[0] * dims[1] * dims[2]) / dims[axis];
}

function lineGeom(dims: Dims, axis: number) {
  const strides = [1, dims[0], dims[0] * dims[1]];
  const others = [0, 1, 2].filter((x) => x !== axis);
  return { n: dims[axis], stride: strides[axis], n1: dims[others[0]], s1: strides[others[0]], s2: strides[others[1]] };
}

/** Inicializa a distância ao quadrado: 0 nas sementes, "infinito" no resto. */
export function edtInit(seed: Uint8Array, out: F32 = new Float32Array(seed.length)): F32 {
  for (let i = 0; i < seed.length; i++) out[i] = seed[i] ? 0 : EDT_INF;
  return out;
}

/** Uma passagem da transformada de distância (distâncias ao quadrado, no próprio array) nas linhas [from, to). */
export function edtAxis(f: F32, dims: Dims, spacing: Vec3, axis: number, from: number, to: number) {
  const { n, stride, n1, s1, s2 } = lineGeom(dims, axis);
  const h = spacing[axis];
  const g = new Float64Array(n), d = new Float64Array(n), x = new Float64Array(n);
  const v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let t = 0; t < n; t++) x[t] = t * h;
  for (let line = from; line < to; line++) {
    const base = (line % n1) * s1 + Math.floor(line / n1) * s2;
    let any = false;
    for (let t = 0; t < n; t++) {
      g[t] = f[base + t * stride];
      if (g[t] < EDT_INF) any = true;
    }
    if (!any) continue;
    // envelope inferior das parábolas
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < n; q++) {
      if (g[q] >= EDT_INF) continue;
      if (g[v[0]] >= EDT_INF) {
        v[0] = q;
        continue;
      }
      let s = (g[q] + x[q] * x[q] - (g[v[k]] + x[v[k]] * x[v[k]])) / (2 * (x[q] - x[v[k]]));
      while (k > 0 && s <= z[k]) {
        k--;
        s = (g[q] + x[q] * x[q] - (g[v[k]] + x[v[k]] * x[v[k]])) / (2 * (x[q] - x[v[k]]));
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < x[q]) k++;
      const dx = x[q] - x[v[k]];
      d[q] = dx * dx + g[v[k]];
    }
    for (let t = 0; t < n; t++) f[base + t * stride] = d[t];
  }
}

/** Converte distâncias ao quadrado em mm (sem semente → 1e9, como a versão por chanfro; limite opcional). */
export function edtFinish(f: F32, maxDist = Infinity, from = 0, to = f.length) {
  for (let i = from; i < to; i++) {
    const s = f[i] >= EDT_INF * 0.5 ? 1e9 : Math.sqrt(f[i]);
    f[i] = s > maxDist ? maxDist : s;
  }
}

/** Distância euclidiana exata (mm) de cada voxel à semente mais próxima — versão num só processo. */
export function distanceTransform(seed: Uint8Array, dims: Dims, spacing: Vec3, maxDist = Infinity): F32 {
  const f = edtInit(seed);
  for (let a = 0; a < 3; a++) edtAxis(f, dims, spacing, a, 0, lineCount(dims, a));
  edtFinish(f, maxDist);
  return f;
}

export function gaussKernel(sigma: number): F32 {
  const radius = Math.max(1, Math.ceil(sigma * 2.5));
  const k = new Float32Array(2 * radius + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) sum += k[i + radius] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
}

/** Uma passagem do desfoque gaussiano (src → dst) nas linhas [from, to), com bordos replicados. */
export function blurAxis(src: F32, dst: F32, dims: Dims, kernel: F32, axis: number, from: number, to: number) {
  const { n, stride, n1, s1, s2 } = lineGeom(dims, axis);
  const radius = (kernel.length - 1) / 2;
  const line = new Float32Array(n);
  for (let l = from; l < to; l++) {
    const base = (l % n1) * s1 + Math.floor(l / n1) * s2;
    for (let t = 0; t < n; t++) line[t] = src[base + t * stride];
    for (let t = 0; t < n; t++) {
      let acc = 0;
      for (let r = -radius; r <= radius; r++) {
        let tt = t + r;
        if (tt < 0) tt = 0;
        else if (tt >= n) tt = n - 1;
        acc += line[tt] * kernel[r + radius];
      }
      dst[base + t * stride] = acc;
    }
  }
}
