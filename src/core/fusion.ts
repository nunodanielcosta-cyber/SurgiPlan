/**
 * Fusão de imagem: uma segunda série (RM, PET, outra TAC, TAC de planeamento) registada rigidamente à TAC principal.
 *  - transformação rígida (rotação em torno do centro da TAC principal + translação);
 *  - registo automático por informação mútua normalizada (multi-resolução, descida por coordenadas);
 *  - reamostragem trilinear para a grelha principal (para sobreposição e análise voxel a voxel);
 *  - PET: fator SUV (peso corporal) e segmentação metabólica (limiar % SUVmax ou SUV absoluto).
 */
import { applyRigid, rodrigues, type Mat3 } from './registration';
import type { Dims, Vec3, Volume } from './volume';

/** [rx, ry, rz] em graus, [tx, ty, tz] em mm */
export type RigidParams = [number, number, number, number, number, number];

export interface RigidTransform {
  /** ponto da TAC principal (LPS) → ponto da série secundária (LPS): y = R·(x − c) + c + t */
  R: Mat3;
  t: Vec3;
  c: Vec3;
}

export function paramsToTransform(p: RigidParams, c: Vec3): RigidTransform {
  const d = Math.PI / 180;
  const Rx = rodrigues([p[0] * d, 0, 0]), Ry = rodrigues([0, p[1] * d, 0]), Rz = rodrigues([0, 0, p[2] * d]);
  return { R: mul3(Rz, mul3(Ry, Rx)), t: [p[3], p[4], p[5]], c };
}

function mul3(a: Mat3, b: Mat3): Mat3 {
  const o = new Array(9).fill(0) as unknown as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return o;
}

export function transformPoint(T: RigidTransform, x: Vec3): Vec3 {
  const y = applyRigid(T.R, [0, 0, 0], [x[0] - T.c[0], x[1] - T.c[1], x[2] - T.c[2]]);
  return [y[0] + T.c[0] + T.t[0], y[1] + T.c[1] + T.t[1], y[2] + T.c[2] + T.t[2]];
}

export const volumeCenter = (v: Pick<Volume, 'dims' | 'origin' | 'spacing'>): Vec3 =>
  [0, 1, 2].map((a) => v.origin[a] + ((v.dims[a] - 1) * v.spacing[a]) / 2) as Vec3;

/** Amostragem trilinear (NaN fora do volume). */
export function sampleTrilinear(v: Pick<Volume, 'dims' | 'origin' | 'spacing' | 'data'>, p: Vec3): number {
  const [nx, ny, nz] = v.dims;
  const fx = (p[0] - v.origin[0]) / v.spacing[0], fy = (p[1] - v.origin[1]) / v.spacing[1], fz = (p[2] - v.origin[2]) / v.spacing[2];
  if (fx < 0 || fy < 0 || fz < 0 || fx > nx - 1 || fy > ny - 1 || fz > nz - 1) return NaN;
  const i = Math.min(nx - 2, Math.floor(fx)), j = Math.min(ny - 2, Math.floor(fy)), k = Math.min(nz - 2, Math.floor(fz));
  const a = fx - i, b = fy - j, c = fz - k;
  const d = v.data, sy = nx, sz = nx * ny, o = i + sy * j + sz * k;
  if (nx < 2 || ny < 2 || nz < 2) return d[o];
  const c00 = d[o] * (1 - a) + d[o + 1] * a;
  const c10 = d[o + sy] * (1 - a) + d[o + sy + 1] * a;
  const c01 = d[o + sz] * (1 - a) + d[o + sz + 1] * a;
  const c11 = d[o + sz + sy] * (1 - a) + d[o + sz + sy + 1] * a;
  return (c00 * (1 - b) + c10 * b) * (1 - c) + (c01 * (1 - b) + c11 * b) * c;
}

/** Reamostra a série secundária na grelha da principal (NaN fora do campo da secundária → 0 com máscara). */
export function resampleToGrid(sec: Volume, grid: Pick<Volume, 'dims' | 'origin' | 'spacing'>, T: RigidTransform, fill = 0): Float32Array {
  const [nx, ny, nz] = grid.dims;
  const out = new Float32Array(nx * ny * nz);
  // y = R·(x − c) + c + t é afim em (i, j, k): incrementa ao longo de i
  const R = T.R;
  const base = (i: number, j: number, k: number): Vec3 => transformPoint(T, [grid.origin[0] + i * grid.spacing[0], grid.origin[1] + j * grid.spacing[1], grid.origin[2] + k * grid.spacing[2]]);
  const di: Vec3 = [R[0] * grid.spacing[0], R[3] * grid.spacing[0], R[6] * grid.spacing[0]];
  let q = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++) {
      const p = base(0, j, k);
      for (let i = 0; i < nx; i++, q++) {
        const v = sampleTrilinear(sec, p);
        out[q] = Number.isNaN(v) ? fill : v;
        p[0] += di[0];
        p[1] += di[1];
        p[2] += di[2];
      }
    }
  return out;
}

/** Reduz um volume para metade em cada eixo (média 2×2×2). */
export function downsample2(v: Volume): Volume {
  const [nx, ny, nz] = v.dims;
  const mx = Math.max(1, nx >> 1), my = Math.max(1, ny >> 1), mz = Math.max(1, nz >> 1);
  const out = new Float32Array(mx * my * mz);
  for (let k = 0; k < mz; k++)
    for (let j = 0; j < my; j++)
      for (let i = 0; i < mx; i++) {
        let s = 0, n = 0;
        for (let c = 0; c < 2; c++)
          for (let b = 0; b < 2; b++)
            for (let a = 0; a < 2; a++) {
              const x = 2 * i + a, y = 2 * j + b, z = 2 * k + c;
              if (x < nx && y < ny && z < nz) {
                s += v.data[x + nx * (y + ny * z)];
                n++;
              }
            }
        out[i + mx * (j + my * k)] = s / n;
      }
  return {
    ...v,
    dims: [mx, my, mz] as Dims,
    spacing: [v.spacing[0] * 2, v.spacing[1] * 2, v.spacing[2] * 2],
    origin: [v.origin[0] + v.spacing[0] / 2, v.origin[1] + v.spacing[1] / 2, v.origin[2] + v.spacing[2] / 2],
    data: out,
  };
}

function robustRange(d: Float32Array, step = 7): [number, number] {
  const s: number[] = [];
  for (let i = 0; i < d.length; i += step) if (Number.isFinite(d[i])) s.push(d[i]);
  s.sort((a, b) => a - b);
  if (!s.length) return [0, 1];
  const lo = s[Math.floor(s.length * 0.005)], hi = s[Math.floor(s.length * 0.995)];
  return [lo, hi > lo ? hi : lo + 1];
}

/** Centróide dos voxels acima da média (aproximação do "corpo"). */
function brightCentroid(v: Volume): Vec3 {
  let m = 0;
  for (let i = 0; i < v.data.length; i++) m += v.data[i];
  m /= v.data.length;
  const c: Vec3 = [0, 0, 0];
  let n = 0;
  const [nx, ny] = v.dims;
  for (let q = 0; q < v.data.length; q++) {
    if (v.data[q] <= m) continue;
    const i = q % nx, j = Math.floor(q / nx) % ny, k = Math.floor(q / (nx * ny));
    c[0] += v.origin[0] + i * v.spacing[0];
    c[1] += v.origin[1] + j * v.spacing[1];
    c[2] += v.origin[2] + k * v.spacing[2];
    n++;
  }
  return n ? (c.map((x) => x / n) as Vec3) : volumeCenter(v);
}

/** Translação inicial que alinha os centróides (para séries sem o mesmo referencial). */
export function initialParams(primary: Volume, sec: Volume, sameFrame: boolean): RigidParams {
  if (sameFrame) return [0, 0, 0, 0, 0, 0];
  const a = brightCentroid(primary), b = brightCentroid(sec);
  return [0, 0, 0, b[0] - a[0], b[1] - a[1], b[2] - a[2]];
}

const BINS = 32;

class NMI {
  private fx: Float32Array;
  private fy: Float32Array;
  private fz: Float32Array;
  private fb: Uint8Array;
  private hist = new Float64Array(BINS * BINS);
  private lo: number;
  private sc: number;
  constructor(primary: Volume, private sec: Volume, maxSamples: number) {
    const n = primary.data.length;
    const step = Math.max(1, Math.floor(n / maxSamples));
    const [plo, phi] = robustRange(primary.data);
    [this.lo] = robustRange(sec.data);
    const shi = robustRange(sec.data)[1];
    this.sc = (BINS - 1e-6) / (shi - this.lo);
    const psc = (BINS - 1e-6) / (phi - plo);
    const xs: number[] = [], ys: number[] = [], zs: number[] = [], bs: number[] = [];
    const [nx, ny] = primary.dims;
    let seed = 12345;
    for (let q = Math.floor(step / 2); q < n; q += step) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const qq = Math.min(n - 1, q + (seed % step));
      const i = qq % nx, j = Math.floor(qq / nx) % ny, k = Math.floor(qq / (nx * ny));
      xs.push(primary.origin[0] + i * primary.spacing[0]);
      ys.push(primary.origin[1] + j * primary.spacing[1]);
      zs.push(primary.origin[2] + k * primary.spacing[2]);
      bs.push(Math.max(0, Math.min(BINS - 1, Math.floor((primary.data[qq] - plo) * psc))));
    }
    this.fx = Float32Array.from(xs);
    this.fy = Float32Array.from(ys);
    this.fz = Float32Array.from(zs);
    this.fb = Uint8Array.from(bs);
  }
  /** NMI = (H(A) + H(B)) / H(A,B); maior = melhor. */
  value(T: RigidTransform): number {
    const h = this.hist;
    h.fill(0);
    const R = T.R, c = T.c, t = T.t;
    let n = 0;
    const p: Vec3 = [0, 0, 0];
    for (let s = 0; s < this.fx.length; s++) {
      const x = this.fx[s] - c[0], y = this.fy[s] - c[1], z = this.fz[s] - c[2];
      p[0] = R[0] * x + R[1] * y + R[2] * z + c[0] + t[0];
      p[1] = R[3] * x + R[4] * y + R[5] * z + c[1] + t[1];
      p[2] = R[6] * x + R[7] * y + R[8] * z + c[2] + t[2];
      const v = sampleTrilinear(this.sec, p);
      if (Number.isNaN(v)) continue;
      // interpolação parcial entre os dois bins vizinhos (função de custo mais suave)
      const f = Math.max(0, Math.min(BINS - 1.000001, (v - this.lo) * this.sc - 0.5));
      const b0 = Math.floor(f), w = f - b0;
      const row = this.fb[s] * BINS;
      h[row + b0] += 1 - w;
      if (b0 + 1 < BINS) h[row + b0 + 1] += w;
      n++;
    }
    if (n < 100) return 0;
    const pa = new Float64Array(BINS), pb = new Float64Array(BINS);
    let hab = 0;
    for (let a = 0; a < BINS; a++)
      for (let b = 0; b < BINS; b++) {
        const pr = h[a * BINS + b] / n;
        if (pr > 0) hab -= pr * Math.log(pr);
        pa[a] += pr;
        pb[b] += pr;
      }
    let ha = 0, hb = 0;
    for (let a = 0; a < BINS; a++) {
      if (pa[a] > 0) ha -= pa[a] * Math.log(pa[a]);
      if (pb[a] > 0) hb -= pb[a] * Math.log(pb[a]);
    }
    // penaliza pouca sobreposição (evita "fugir" para fora do campo)
    const overlap = n / this.fx.length;
    return hab > 0 ? ((ha + hb) / hab) * Math.min(1, overlap / 0.5) ** 0.25 : 0;
  }
}

export interface RegisterResult {
  params: RigidParams;
  nmi: number;
  nmiStart: number;
  evaluations: number;
}

/**
 * Registo rígido por NMI, multi-resolução (≈ 8, 4 e 2 mm), com descida por coordenadas e passo decrescente.
 */
export function registerRigid(primary: Volume, sec: Volume, init: RigidParams, progress: (m: string) => void = () => {}, levels = 3): RegisterResult {
  const c = volumeCenter(primary);
  // pirâmides: até o espaçamento grosseiro ≈ 8 mm
  const pyr = (v: Volume) => {
    const out = [v];
    while (out.length < 6 && out[out.length - 1].spacing[0] < 4 && Math.min(...out[out.length - 1].dims) > 16) out.push(downsample2(out[out.length - 1]));
    return out;
  };
  const pp = pyr(primary), sp = pyr(sec);
  let p = init.slice() as RigidParams;
  let evals = 0;
  let nmiStart = 0, best = 0;
  const nLev = Math.min(levels, pp.length);
  for (let L = nLev - 1; L >= 0; L--) {
    const pv = pp[Math.min(L + pp.length - nLev, pp.length - 1)];
    const sv = sp[Math.min(L + sp.length - nLev, sp.length - 1)] ?? sp[sp.length - 1];
    const cost = new NMI(pv, sv, L === 0 ? 60000 : 30000);
    const f = (q: RigidParams) => {
      evals++;
      return cost.value(paramsToTransform(q, c));
    };
    best = f(p);
    if (L === nLev - 1) nmiStart = best;
    let stepR = L === nLev - 1 ? 4 : 1.5, stepT = L === nLev - 1 ? 8 : 3;
    const minR = L === 0 ? 0.1 : 0.4, minT = L === 0 ? 0.2 : 0.8;
    while (stepR >= minR || stepT >= minT) {
      let improved = false;
      for (let k = 0; k < 6; k++) {
        const st = k < 3 ? stepR : stepT;
        for (const sgn of [1, -1]) {
          const q = p.slice() as RigidParams;
          q[k] += sgn * st;
          const v = f(q);
          if (v > best + 1e-7) {
            best = v;
            p = q;
            improved = true;
            // continua na mesma direção enquanto melhorar
            for (let rep = 0; rep < 8; rep++) {
              const q2 = p.slice() as RigidParams;
              q2[k] += sgn * st;
              const v2 = f(q2);
              if (v2 > best + 1e-7) {
                best = v2;
                p = q2;
              } else break;
            }
            break;
          }
        }
      }
      if (!improved) {
        stepR /= 2;
        stepT /= 2;
      }
    }
    progress(`Registo: nível ${nLev - L}/${nLev} · NMI ${best.toFixed(4)}`);
  }
  return { params: p, nmi: best, nmiStart, evaluations: evals };
}

// ---------------------------------------------------------------- PET
export interface PetInfo {
  units: string;
  weightKg: number;
  injectedBq: number;
  halfLifeS: number;
  /** segundos desde a meia-noite */
  injectionTime: number;
  seriesTime: number;
  decayCorrection: string;
}

/** "HHMMSS.frac" → segundos */
export function dicomTimeToSec(t: string): number {
  if (!t) return NaN;
  const s = t.replace(/:/g, '').trim();
  const h = Number(s.slice(0, 2)), m = Number(s.slice(2, 4) || '0'), sec = Number(s.slice(4) || '0');
  return h * 3600 + m * 60 + sec;
}

/** Fator para converter Bq/ml em SUV (peso corporal). null se faltarem dados. */
export function suvFactor(p: PetInfo): number | null {
  if (/^GML$/i.test(p.units)) return 1;
  if (!/BQML/i.test(p.units)) return null;
  if (!(p.weightKg > 0) || !(p.injectedBq > 0) || !(p.halfLifeS > 0)) return null;
  let dt = p.seriesTime - p.injectionTime;
  if (!Number.isFinite(dt)) return null;
  if (dt < 0) dt += 86400;
  // com DecayCorrection = START as imagens estão corrigidas para o início da aquisição
  // ADMIN: imagens já corrigidas para a hora da injeção; START (habitual) ou NONE: corrige a dose para o início da série
  const dose = /ADMIN/i.test(p.decayCorrection) ? p.injectedBq : p.injectedBq * Math.pow(2, -dt / p.halfLifeS);
  return (p.weightKg * 1000) / dose;
}

export interface MetabolicResult {
  voxels: number[];
  suvMax: number;
  suvMean: number;
  peak: Vec3;
  mtvCm3: number;
  tlg: number;
  threshold: number;
}

/**
 * Volume metabólico a partir de uma semente: limiar = fração do SUVmax local (ex.: 41 %) ou SUV absoluto,
 * crescimento conexo (6-vizinhança) limitado a uma esfera.
 */
export function segmentMetabolic(
  grid: Pick<Volume, 'dims' | 'spacing' | 'origin'>,
  suv: Float32Array,
  seed: Vec3,
  o: { mode: 'percent' | 'absolute'; value: number; radiusMm: number; occupied?: Uint8Array },
): MetabolicResult | null {
  const [nx, ny, nz] = grid.dims;
  const s = grid.spacing[0];
  const R = Math.ceil(o.radiusMm / s);
  // máximo local (dentro de 15 mm da semente) → pico
  let peak = -Infinity, pk = [seed[0], seed[1], seed[2]];
  const r0 = Math.ceil(15 / s);
  for (let dk = -r0; dk <= r0; dk++)
    for (let dj = -r0; dj <= r0; dj++)
      for (let di = -r0; di <= r0; di++) {
        const i = seed[0] + di, j = seed[1] + dj, k = seed[2] + dk;
        if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz || (di * di + dj * dj + dk * dk) > r0 * r0) continue;
        const v = suv[i + nx * (j + ny * k)];
        if (v > peak) {
          peak = v;
          pk = [i, j, k];
        }
      }
  if (!(peak > 0)) return null;
  const thr = o.mode === 'percent' ? (peak * o.value) / 100 : o.value;
  if (peak < thr) return null;
  const start = pk[0] + nx * (pk[1] + ny * pk[2]);
  const seen = new Uint8Array(nx * ny * nz);
  const stack = [start];
  seen[start] = 1;
  const out: number[] = [];
  let sum = 0;
  while (stack.length) {
    const q = stack.pop()!;
    out.push(q);
    sum += suv[q];
    const i = q % nx, j = Math.floor(q / nx) % ny, k = Math.floor(q / (nx * ny));
    for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const x = i + a, y = j + b, z = k + c;
      if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
      if ((x - pk[0]) ** 2 + (y - pk[1]) ** 2 + (z - pk[2]) ** 2 > R * R) continue;
      const w = x + nx * (y + ny * z);
      if (seen[w]) continue;
      seen[w] = 1;
      if (suv[w] >= thr && !(o.occupied && o.occupied[w])) stack.push(w);
    }
  }
  const vv = (grid.spacing[0] * grid.spacing[1] * grid.spacing[2]) / 1000;
  const mean = sum / out.length;
  return {
    voxels: out, suvMax: peak, suvMean: mean,
    peak: [grid.origin[0] + pk[0] * s, grid.origin[1] + pk[1] * grid.spacing[1], grid.origin[2] + pk[2] * grid.spacing[2]],
    mtvCm3: out.length * vv, tlg: mean * out.length * vv, threshold: thr,
  };
}
