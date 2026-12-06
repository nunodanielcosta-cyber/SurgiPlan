/**
 * Registo deformável multimodal (TAC/RM/TAC pós-operatória), depois do rígido.
 *
 * As duas imagens são descritas por autossemelhança local (descritor tipo MIND: para cada voxel, quão
 * parecido é o seu bairro com os 6 bairros vizinhos), o que é independente da modalidade. O campo de
 * deslocamentos é estimado por «demons» sobre os 6 canais, regularizado por suavização gaussiana
 * (difusão), em 2 resoluções numa grelha grosseira (≈ 3 mm). Limita-se o deslocamento máximo.
 */
import { gaussianBlur3D, type Dims, type Vec3, type Volume } from './volume';
import { resampleToGrid, sampleTrilinear, transformPoint, type RigidTransform } from './fusion';

export interface DeformField {
  dims: Dims;
  origin: Vec3;
  spacing: Vec3;
  /** deslocamento (mm) no espaço da principal: a principal em x corresponde à secundária (rígida) em x + u(x) */
  ux: Float32Array;
  uy: Float32Array;
  uz: Float32Array;
}

export interface DeformResult {
  field: DeformField;
  /** semelhança (correlação média dos descritores) antes e depois */
  simBefore: number;
  simAfter: number;
  maxDispMm: number;
  meanDispMm: number;
}

/** Grelha grosseira com espaçamento ≈ `mm` sobre o volume principal. */
function coarseGrid(v: Pick<Volume, 'dims' | 'origin' | 'spacing'>, mm: number) {
  const spacing = v.spacing.map((s) => Math.max(s, mm)) as Vec3;
  const dims = [0, 1, 2].map((a) => Math.max(4, Math.round(((v.dims[a] - 1) * v.spacing[a]) / spacing[a]) + 1)) as Dims;
  return { dims, origin: v.origin.slice() as Vec3, spacing };
}

/** Descritor tipo MIND (6 canais) de uma imagem. */
export function mindDescriptor(img: Float32Array, dims: Dims): Float32Array[] {
  const [nx, ny, nz] = dims;
  const n = nx * ny * nz;
  const offs = [1, -1, nx, -nx, nx * ny, -nx * ny];
  const dists: Float32Array[] = offs.map((o) => {
    const d = new Float32Array(n);
    for (let q = 0; q < n; q++) {
      const r = q + o;
      const v = r >= 0 && r < n ? img[r] : img[q];
      const df = img[q] - v;
      d[q] = df * df;
    }
    return gaussianBlur3D(d, dims, 0.8);
  });
  const out = dists.map(() => new Float32Array(n));
  for (let q = 0; q < n; q++) {
    let mean = 0;
    for (const d of dists) mean += d[q];
    mean = mean / 6 + 1e-6;
    let mx = 0;
    for (let c = 0; c < 6; c++) {
      const val = Math.exp(-dists[c][q] / mean);
      out[c][q] = val;
      if (val > mx) mx = val;
    }
    for (let c = 0; c < 6; c++) out[c][q] /= mx || 1;
  }
  return out;
}

/** Normaliza intensidades para [0, 1] (percentis 1–99), para os descritores não dependerem da escala. */
function normalize(img: Float32Array): Float32Array {
  const s = Array.from(img.filter((_, i) => i % 7 === 0)).sort((a, b) => a - b);
  const lo = s[Math.floor(s.length * 0.01)] ?? 0, hi = s[Math.floor(s.length * 0.99)] ?? 1;
  const out = new Float32Array(img.length);
  const r = hi - lo || 1;
  for (let i = 0; i < img.length; i++) out[i] = Math.max(0, Math.min(1, (img[i] - lo) / r));
  return out;
}

function sampleField(a: Float32Array, dims: Dims, x: number, y: number, z: number): number {
  const [nx, ny, nz] = dims;
  const fx = Math.max(0, Math.min(nx - 1.001, x)), fy = Math.max(0, Math.min(ny - 1.001, y)), fz = Math.max(0, Math.min(nz - 1.001, z));
  const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
  const u = fx - i, v = fy - j, w = fz - k;
  const sy = nx, sz = nx * ny, o = i + sy * j + sz * k;
  const i1 = i + 1 < nx ? 1 : 0, j1 = j + 1 < ny ? sy : 0, k1 = k + 1 < nz ? sz : 0;
  const c00 = a[o] * (1 - u) + a[o + i1] * u, c10 = a[o + j1] * (1 - u) + a[o + j1 + i1] * u;
  const c01 = a[o + k1] * (1 - u) + a[o + k1 + i1] * u, c11 = a[o + k1 + j1] * (1 - u) + a[o + k1 + j1 + i1] * u;
  return (c00 * (1 - v) + c10 * v) * (1 - w) + (c01 * (1 - v) + c11 * v) * w;
}

/** Imagem (canais) deformada pelo campo u (em voxels da grelha). */
function warp(ch: Float32Array[], dims: Dims, u: Float32Array[], out: Float32Array[]) {
  const [nx, ny, nz] = dims;
  let q = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, q++) {
        const x = i + u[0][q], y = j + u[1][q], z = k + u[2][q];
        for (let c = 0; c < ch.length; c++) out[c][q] = sampleField(ch[c], dims, x, y, z);
      }
}

function similarity(a: Float32Array[], b: Float32Array[], mask: Uint8Array): number {
  let s = 0, n = 0;
  for (let c = 0; c < a.length; c++) {
    let ma = 0, mb = 0, m = 0;
    for (let q = 0; q < mask.length; q++) if (mask[q]) { ma += a[c][q]; mb += b[c][q]; m++; }
    if (!m) continue;
    ma /= m;
    mb /= m;
    let sab = 0, saa = 0, sbb = 0;
    for (let q = 0; q < mask.length; q++) if (mask[q]) {
      const x = a[c][q] - ma, y = b[c][q] - mb;
      sab += x * y;
      saa += x * x;
      sbb += y * y;
    }
    s += sab / Math.sqrt(saa * sbb || 1);
    n++;
  }
  return n ? s / n : 0;
}

function downsample(img: Float32Array, dims: Dims): { img: Float32Array; dims: Dims } {
  const [nx, ny, nz] = dims;
  const d2: Dims = [Math.max(4, nx >> 1), Math.max(4, ny >> 1), Math.max(4, nz >> 1)];
  const out = new Float32Array(d2[0] * d2[1] * d2[2]);
  let q = 0;
  for (let k = 0; k < d2[2]; k++)
    for (let j = 0; j < d2[1]; j++)
      for (let i = 0; i < d2[0]; i++, q++) out[q] = sampleField(img, dims, i * ((nx - 1) / (d2[0] - 1)), j * ((ny - 1) / (d2[1] - 1)), k * ((nz - 1) / (d2[2] - 1)));
  return { img: out, dims: d2 };
}

function upsampleField(u: Float32Array, from: Dims, to: Dims, scale: number): Float32Array {
  const out = new Float32Array(to[0] * to[1] * to[2]);
  let q = 0;
  for (let k = 0; k < to[2]; k++)
    for (let j = 0; j < to[1]; j++)
      for (let i = 0; i < to[0]; i++, q++)
        out[q] = scale * sampleField(u, from, i * ((from[0] - 1) / (to[0] - 1)), j * ((from[1] - 1) / (to[1] - 1)), k * ((from[2] - 1) / (to[2] - 1)));
  return out;
}

/**
 * Demons nos descritores numa grelha; devolve u (em voxels dessa grelha).
 */
function demons(F: Float32Array[], M: Float32Array[], dims: Dims, mask: Uint8Array, init: Float32Array[] | null, iters: number, sigmaFluid: number, sigmaDiff: number, maxVox: number) {
  const n = dims[0] * dims[1] * dims[2];
  const [nx, ny] = dims;
  const u = init ?? [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  const W = M.map(() => new Float32Array(n));
  for (let it = 0; it < iters; it++) {
    warp(M, dims, u, W);
    const du = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    let q = 0;
    for (let k = 0; k < dims[2]; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++, q++) {
          if (!mask[q] || i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === dims[2] - 1) continue;
          let gx = 0, gy = 0, gz = 0, g2 = 0, d2 = 0;
          for (let c = 0; c < F.length; c++) {
            const diff = W[c][q] - F[c][q];
            // gradiente simétrico (média dos gradientes da fixa e da deformada)
            const ax = (W[c][q + 1] - W[c][q - 1] + F[c][q + 1] - F[c][q - 1]) / 4;
            const ay = (W[c][q + nx] - W[c][q - nx] + F[c][q + nx] - F[c][q - nx]) / 4;
            const az = (W[c][q + nx * ny] - W[c][q - nx * ny] + F[c][q + nx * ny] - F[c][q - nx * ny]) / 4;
            gx += diff * ax;
            gy += diff * ay;
            gz += diff * az;
            g2 += ax * ax + ay * ay + az * az;
            d2 += diff * diff;
          }
          const den = g2 + d2 + 1e-9;
          du[0][q] = -gx / den;
          du[1][q] = -gy / den;
          du[2][q] = -gz / den;
        }
    for (let a = 0; a < 3; a++) {
      const s = gaussianBlur3D(du[a], dims, sigmaFluid);
      for (let p = 0; p < n; p++) u[a][p] += s[p];
      const r = gaussianBlur3D(u[a], dims, sigmaDiff);
      for (let p = 0; p < n; p++) u[a][p] = Math.max(-maxVox, Math.min(maxVox, r[p]));
    }
  }
  return u;
}

/**
 * Registo deformável da secundária (já com o rígido T: principal → secundária) sobre a principal.
 * `gridMm` ≈ espaçamento da grelha de cálculo; `maxDispMm` limita o deslocamento.
 */
export function registerDeformable(primary: Volume, sec: Volume, T: RigidTransform, o: { gridMm?: number; iterations?: number; maxDispMm?: number; progress?: (m: string) => void } = {}): DeformResult {
  const gridMm = o.gridMm ?? 3, iters = o.iterations ?? 40, maxMm = o.maxDispMm ?? 20;
  const progress = o.progress ?? (() => {});
  const g = coarseGrid(primary, gridMm);
  // principal e secundária (rígida) na grelha grosseira
  const pf = new Float32Array(g.dims[0] * g.dims[1] * g.dims[2]);
  const secMask = new Uint8Array(pf.length);
  let q = 0;
  for (let k = 0; k < g.dims[2]; k++)
    for (let j = 0; j < g.dims[1]; j++)
      for (let i = 0; i < g.dims[0]; i++, q++) {
        const p: Vec3 = [g.origin[0] + i * g.spacing[0], g.origin[1] + j * g.spacing[1], g.origin[2] + k * g.spacing[2]];
        pf[q] = sampleTrilinear(primary, p);
        const s = sampleTrilinear(sec, transformPoint(T, p));
        secMask[q] = Number.isNaN(s) ? 0 : 1;
      }
  for (let i = 0; i < pf.length; i++) if (Number.isNaN(pf[i])) pf[i] = 0;
  const sf = resampleToGrid(sec, g, T, 0);
  // máscara: campo comum e fora do ar exterior
  const P = normalize(pf), S = normalize(sf);
  const mask = new Uint8Array(pf.length);
  for (let i = 0; i < mask.length; i++) mask[i] = secMask[i] && (P[i] > 0.02 || S[i] > 0.02) ? 1 : 0;
  // 2 resoluções
  progress('Registo deformável: resolução grosseira…');
  const pd = downsample(P, g.dims), sd = downsample(S, g.dims), md = downsample(Float32Array.from(mask), g.dims);
  const mdm = Uint8Array.from(md.img, (x) => (x > 0.5 ? 1 : 0));
  const Fd = mindDescriptor(pd.img, pd.dims), Md = mindDescriptor(sd.img, sd.dims);
  const vox = (g.spacing[0] + g.spacing[1] + g.spacing[2]) / 3;
  let u = demons(Fd, Md, pd.dims, mdm, null, Math.round(iters * 0.75), 1.0, 1.5, maxMm / (2 * vox));
  progress('Registo deformável: resolução fina…');
  const scale = [0, 1, 2].map((a) => (g.dims[a] - 1) / (pd.dims[a] - 1));
  const u0 = u.map((c, a) => upsampleField(c, pd.dims, g.dims, scale[a]));
  const F = mindDescriptor(P, g.dims), M = mindDescriptor(S, g.dims);
  const W0 = M.map(() => new Float32Array(P.length));
  warp(M, g.dims, [new Float32Array(P.length), new Float32Array(P.length), new Float32Array(P.length)], W0);
  const simBefore = similarity(F, W0, mask);
  u = demons(F, M, g.dims, mask, u0, iters, 1.0, 2.0, maxMm / vox);
  warp(M, g.dims, u, W0);
  const simAfter = similarity(F, W0, mask);
  // em mm, no espaço da principal (os eixos da grelha coincidem com os da principal)
  const ux = u[0].map((x) => x * g.spacing[0]), uy = u[1].map((x) => x * g.spacing[1]), uz = u[2].map((x) => x * g.spacing[2]);
  let mx = 0, sum = 0, cnt = 0;
  for (let i = 0; i < ux.length; i++)
    if (mask[i]) {
      const d = Math.hypot(ux[i], uy[i], uz[i]);
      mx = Math.max(mx, d);
      sum += d;
      cnt++;
    }
  return { field: { dims: g.dims, origin: g.origin, spacing: g.spacing, ux, uy, uz }, simBefore, simAfter, maxDispMm: mx, meanDispMm: cnt ? sum / cnt : 0 };
}

/** Deslocamento (mm) num ponto da principal. */
export function displacementAt(f: DeformField, p: Vec3): Vec3 {
  const x = (p[0] - f.origin[0]) / f.spacing[0], y = (p[1] - f.origin[1]) / f.spacing[1], z = (p[2] - f.origin[2]) / f.spacing[2];
  return [sampleField(f.ux, f.dims, x, y, z), sampleField(f.uy, f.dims, x, y, z), sampleField(f.uz, f.dims, x, y, z)];
}

/** Reamostra a secundária na grelha da principal com o rígido + campo deformável. */
export function resampleDeformed(sec: Volume, grid: Pick<Volume, 'dims' | 'origin' | 'spacing'>, T: RigidTransform, f: DeformField, fill = 0): Float32Array {
  const [nx, ny, nz] = grid.dims;
  const out = new Float32Array(nx * ny * nz);
  let q = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, q++) {
        const p: Vec3 = [grid.origin[0] + i * grid.spacing[0], grid.origin[1] + j * grid.spacing[1], grid.origin[2] + k * grid.spacing[2]];
        const d = displacementAt(f, p);
        const v = sampleTrilinear(sec, transformPoint(T, [p[0] + d[0], p[1] + d[1], p[2] + d[2]]));
        out[q] = Number.isNaN(v) ? fill : v;
      }
  return out;
}
