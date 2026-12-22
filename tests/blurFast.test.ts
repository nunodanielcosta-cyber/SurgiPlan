import { describe, expect, it } from 'vitest';
import { gaussianBlur3D } from '../src/core/volume';
import type { Dims } from '../src/core/volume';

/** referência: convolução separável direta com limites replicados (a versão original) */
function ref(src: Float32Array, dims: Dims, sigma: number) {
  const radius = Math.max(1, Math.ceil(sigma * 2.5)), k: number[] = [];
  let sum = 0;
  for (let i = -radius; i <= radius; i++) (k.push(Math.exp(-(i * i) / (2 * sigma * sigma)))), (sum += k[k.length - 1]);
  const [nx, ny, nz] = dims, st = [1, nx, nx * ny], sz = [nx, ny, nz];
  let a = Float64Array.from(src);
  for (let ax = 0; ax < 3; ax++) {
    const b = new Float64Array(a.length);
    for (let z = 0; z < nz; z++)
      for (let y = 0; y < ny; y++)
        for (let x = 0; x < nx; x++) {
          const c = [x, y, z], i = x + nx * (y + ny * z);
          let acc = 0;
          for (let r = -radius; r <= radius; r++) {
            const t = Math.min(sz[ax] - 1, Math.max(0, c[ax] + r));
            acc += a[i + (t - c[ax]) * st[ax]] * (k[r + radius] / sum);
          }
          b[i] = acc;
        }
    a = b;
  }
  return a;
}

describe('desfoque gaussiano 3D (atalhos para linhas constantes e interior)', () => {
  it('igual à convolução direta numa máscara binária e num campo contínuo', () => {
    const dims: Dims = [23, 17, 11];
    const bin = new Float32Array(23 * 17 * 11), cont = new Float32Array(bin.length);
    for (let z = 0; z < 11; z++)
      for (let y = 0; y < 17; y++)
        for (let x = 0; x < 23; x++) {
          const i = x + 23 * (y + 17 * z);
          bin[i] = (x - 11) ** 2 + (y - 8) ** 2 + (z - 5) ** 2 < 16 || (x === 2 && y > 3) ? 1 : 0;
          cont[i] = Math.sin(x * 0.7) * Math.cos(y * 0.3) + z * 0.1;
        }
    for (const [src, sigma] of [[bin, 1], [bin, 0.6], [cont, 1.4], [bin, 3]] as const) {
      const a = gaussianBlur3D(src, dims, sigma), b = ref(src, dims, sigma);
      let e = 0;
      for (let i = 0; i < a.length; i++) e = Math.max(e, Math.abs(a[i] - b[i]));
      expect(e).toBeLessThan(1e-5);
    }
  });
});
