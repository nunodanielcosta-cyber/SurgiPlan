import { describe, expect, it } from 'vitest';
import { ecaBranches } from '../src/core/vesselBranches';
import type { Vec3 } from '../src/core/volume';

// angio-TAC sintética: carótida direita (x < 0) com bifurcação em z = 0
const sp = 0.7, dims = [90, 80, 130] as const, origin = [-45, -20, -60] as const;
function phantom(lumen: number, tubes: [Vec3, Vec3, number][]) {
  const [nx, ny, nz] = dims;
  const hu = new Int16Array(nx * ny * nz);
  let seed = 7;
  for (let i = 0; i < hu.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    hu[i] = 40 + ((seed % 31) - 15);
  }
  for (const [a, b, r] of tubes) {
    const lo = [0, 1, 2].map((q) => Math.min(a[q], b[q]) - r - 1), hi = [0, 1, 2].map((q) => Math.max(a[q], b[q]) + r + 1);
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
    for (let k = Math.max(0, Math.floor((lo[2] - origin[2]) / sp)); k <= Math.min(nz - 1, Math.ceil((hi[2] - origin[2]) / sp)); k++)
      for (let j = Math.max(0, Math.floor((lo[1] - origin[1]) / sp)); j <= Math.min(ny - 1, Math.ceil((hi[1] - origin[1]) / sp)); j++)
        for (let i = Math.max(0, Math.floor((lo[0] - origin[0]) / sp)); i <= Math.min(nx - 1, Math.ceil((hi[0] - origin[0]) / sp)); i++) {
          const p = [origin[0] + i * sp, origin[1] + j * sp, origin[2] + k * sp];
          const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / L2));
          const d = Math.hypot(p[0] - a[0] - t * ab[0], p[1] - a[1] - t * ab[1], p[2] - a[2] - t * ab[2]);
          if (d <= r) hu[i + nx * (j + ny * k)] = lumen;
        }
  }
  return { hu, dims, spacing: [sp, sp, sp], origin };
}
const trunk: [Vec3, Vec3, number][] = [
  [[-25, 20, -60], [-25, 20, 0], 3.5], // carótida comum
  [[-25, 21, 0], [-31, 34, 40], 2.8], // interna (posterior)
  [[-25, 18, 0], [-22, 6, 40], 2.2], // externa (anterior)
];
const guess = { cca: [[-22, 23, -60], [-22, 23, 3]] as Vec3[], ica: [[-22, 23, 3], [-28, 34, 40]] as Vec3[], eca: [[-22, 23, 3], [-20, 8, 40]] as Vec3[] };

describe('ramos da carótida externa (angio-TAC sem IA)', () => {
  it('tiroideia superior da carótida comum e tronco linguofacial', () => {
    const v = phantom(380, [
      ...trunk,
      [[-25, 17, -7], [-15, 2, -26], 1.3], // tiroideia superior a nascer da comum
      [[-23.8, 14.5, 12], [-21, 4, 19], 1.5], // tronco linguofacial
      [[-21, 4, 19], [-11, -8, 21], 1.2], // lingual
      [[-21, 4, 19], [-31, -6, 31], 1.3], // facial
    ]);
    const r = ecaBranches(v, -1, 0, guess, 4);
    expect(r.status).toBe('resolvida');
    expect(Math.abs(r.bifZ! - 1)).toBeLessThan(5);
    expect(r.staOrigin).toBe('carótida comum');
    expect(r.linguofacial).toBe(true);
  });

  it('tiroideia superior da externa e lingual/facial separadas', () => {
    const v = phantom(380, [
      ...trunk,
      [[-24.5, 15.5, 7], [-15, 2, -14], 1.3], // tiroideia superior a nascer da externa (acima da bifurcação)
      [[-24, 14.5, 11], [-11, 0, 15], 1.2], // lingual
      [[-23, 11, 22], [-31, -4, 32], 1.3], // facial
    ]);
    const r = ecaBranches(v, -1, 0, guess, 4);
    expect(r.status).toBe('resolvida');
    expect(r.staOrigin).toBe('carótida externa');
    expect(r.linguofacial).toBe(false);
  });

  it('sem fase arterial fica indeterminado', () => {
    const v = phantom(150, [...trunk]);
    const r = ecaBranches(v, -1, 0, guess, 4);
    expect(r.status).toBe('indeterminada');
  });
});
