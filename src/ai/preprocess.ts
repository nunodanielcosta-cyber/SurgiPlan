/**
 * Preparação da entrada de um modelo nnU-Net e regresso à grelha de trabalho.
 * Grelha do modelo: RAS canónico, ordem (z, y, x); índice (k, j, i) ↔ RAS (x0 + i·sx, y0 + j·sy, z0 + k·sz).
 * LPS → RAS: (x, y, z) → (−x, −y, z).
 */
import type { Vec3 } from '../core/volume';

export interface ModelGrid {
  /** origem RAS (mm) do voxel (0,0,0) */
  originRAS: Vec3;
  /** espaçamento (x, y, z) em mm */
  spacingXYZ: Vec3;
  /** dimensões (z, y, x) */
  dims: [number, number, number];
}

/** Grelha do modelo que cobre a caixa LPS [lo, hi]. spacingZYX vem do manifesto. */
export function makeModelGrid(lo: Vec3, hi: Vec3, spacingZYX: [number, number, number]): ModelGrid {
  const sx = spacingZYX[2], sy = spacingZYX[1], sz = spacingZYX[0];
  const x0 = -hi[0], x1 = -lo[0], y0 = -hi[1], y1 = -lo[1], z0 = lo[2], z1 = hi[2];
  return {
    originRAS: [x0, y0, z0],
    spacingXYZ: [sx, sy, sz],
    dims: [Math.floor((z1 - z0) / sz) + 1, Math.floor((y1 - y0) / sy) + 1, Math.floor((x1 - x0) / sx) + 1],
  };
}

/** Amostra a imagem (função LPS → intensidade) na grelha do modelo. */
export function sampleToGrid(g: ModelGrid, sample: (x: number, y: number, z: number) => number, progress?: (f: number) => void): Float32Array {
  const [nz, ny, nx] = g.dims;
  const out = new Float32Array(nz * ny * nx);
  let p = 0;
  for (let k = 0; k < nz; k++) {
    if (progress && k % 10 === 0) progress(k / nz);
    const z = g.originRAS[2] + k * g.spacingXYZ[2];
    for (let j = 0; j < ny; j++) {
      const yL = -(g.originRAS[1] + j * g.spacingXYZ[1]);
      for (let i = 0; i < nx; i++, p++) out[p] = sample(-(g.originRAS[0] + i * g.spacingXYZ[0]), yL, z);
    }
  }
  return out;
}

/** Amostrador trilinear de um volume de trabalho (quando não há cortes DICOM originais, ex.: fantoma). */
export function volumeSampler(v: { dims: [number, number, number]; spacing: Vec3; origin: Vec3; data: Float32Array }, fill: number) {
  const [nx, ny, nz] = v.dims;
  return (x: number, y: number, z: number): number => {
    const fx = (x - v.origin[0]) / v.spacing[0], fy = (y - v.origin[1]) / v.spacing[1], fz = (z - v.origin[2]) / v.spacing[2];
    if (fx < 0 || fy < 0 || fz < 0 || fx > nx - 1 || fy > ny - 1 || fz > nz - 1) return fill;
    const i = Math.min(nx - 2, Math.floor(fx)), j = Math.min(ny - 2, Math.floor(fy)), k = Math.min(nz - 2, Math.floor(fz));
    const a = fx - i, b = fy - j, c = fz - k;
    const d = v.data, s1 = nx, s2 = nx * ny, o = i + j * s1 + k * s2;
    const l00 = d[o] * (1 - a) + d[o + 1] * a, l10 = d[o + s1] * (1 - a) + d[o + s1 + 1] * a;
    const l01 = d[o + s2] * (1 - a) + d[o + s2 + 1] * a, l11 = d[o + s2 + s1] * (1 - a) + d[o + s2 + s1 + 1] * a;
    return (l00 * (1 - b) + l10 * b) * (1 - c) + (l01 * (1 - b) + l11 * b) * c;
  };
}

/** Etiquetas na grelha do modelo → valor no ponto LPS (vizinho mais próximo; 0 fora). */
export function labelAt(g: ModelGrid, labels: Uint8Array, x: number, y: number, z: number): number {
  const i = Math.round((-x - g.originRAS[0]) / g.spacingXYZ[0]);
  const j = Math.round((-y - g.originRAS[1]) / g.spacingXYZ[1]);
  const k = Math.round((z - g.originRAS[2]) / g.spacingXYZ[2]);
  const [nz, ny, nx] = g.dims;
  if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return 0;
  return labels[i + nx * (j + ny * k)];
}
