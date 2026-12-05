import { describe, expect, it } from 'vitest';
import { blurAxis, distanceTransform, gaussKernel, lineCount } from '../src/core/lineOps';
import { chamferDistance } from '../src/core/segmentation';
import { gaussianBlur3D, type Dims, type Vec3 } from '../src/core/volume';

describe('operações por linhas', () => {
  const dims: Dims = [23, 17, 11];
  const spacing: Vec3 = [0.8, 1.1, 2.5];
  const n = dims[0] * dims[1] * dims[2];
  it('distância exata = força bruta (anisotrópica)', () => {
    const seed = new Uint8Array(n);
    const pts = [[3, 4, 2], [18, 10, 8], [11, 2, 5]];
    for (const [i, j, k] of pts) seed[i + dims[0] * (j + dims[1] * k)] = 1;
    const d = distanceTransform(seed, dims, spacing);
    let maxErr = 0;
    for (let k = 0; k < dims[2]; k++)
      for (let j = 0; j < dims[1]; j++)
        for (let i = 0; i < dims[0]; i++) {
          const ref = Math.min(...pts.map(([a, b, c]) => Math.hypot((i - a) * spacing[0], (j - b) * spacing[1], (k - c) * spacing[2])));
          maxErr = Math.max(maxErr, Math.abs(d[i + dims[0] * (j + dims[1] * k)] - ref));
        }
    expect(maxErr).toBeLessThan(1e-3);
    // o chanfro é uma aproximação: nunca menor que a distância exata
    const c = chamferDistance(seed, dims, spacing);
    for (let i = 0; i < n; i++) expect(c[i]).toBeGreaterThanOrEqual(d[i] - 1e-3);
  });
  it('sem sementes e com limite', () => {
    expect(distanceTransform(new Uint8Array(n), dims, spacing)[5]).toBe(1e9);
    const seed = new Uint8Array(n);
    seed[0] = 1;
    const d = distanceTransform(seed, dims, spacing, 3);
    expect(Math.max(...d)).toBe(3);
  });
  it('desfoque por linhas, em blocos, = desfoque 3D', () => {
    const src = Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.37) * 100);
    const ref = gaussianBlur3D(src, dims, 1.3);
    const k = gaussKernel(1.3);
    let a = src.slice(), b = new Float32Array(n);
    for (let axis = 0; axis < 3; axis++) {
      const L = lineCount(dims, axis);
      // em 3 blocos, como em 3 processos
      for (const [f, t] of [[0, Math.floor(L / 3)], [Math.floor(L / 3), Math.floor((2 * L) / 3)], [Math.floor((2 * L) / 3), L]]) blurAxis(a, b, dims, k, axis, f, t);
      [a, b] = [b, a];
    }
    for (let i = 0; i < n; i++) expect(a[i]).toBeCloseTo(ref[i], 3);
  });
});
