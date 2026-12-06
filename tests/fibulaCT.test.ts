import { describe, expect, it } from 'vitest';
import { analyzeLegCT, harvestFit } from '../src/core/fibulaCT';
import type { Volume } from '../src/core/volume';

/** Duas pernas sintéticas: tíbia (Ø 24) e perónio (Ø 14, lateral-posterior), com/sem contraste e 2 perfurantes na perna direita. */
function legs(contrast: boolean, fibDiam = 14): Volume {
  const sp = 1, nx = 200, ny = 110, nz = 380;
  const origin: [number, number, number] = [-100, -55, -380];
  const data = new Float32Array(nx * ny * nz).fill(-1000);
  for (let k = 0; k < nz; k++) {
    const z = origin[2] + k * sp;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const x = origin[0] + i * sp, y = origin[1] + j * sp;
        const idx = k * nx * ny + j * nx + i;
        for (const s of [-1, 1]) {
          const lx = x - s * 50, ly = y; // centro da perna
          if (Math.hypot(lx, ly) > 45) continue;
          let v = 40; // músculo
          const tib = Math.hypot(lx, ly + 10);
          if (tib < 12) v = tib < 7 ? 300 : 1200;
          // perónio lateral e posterior: direita (s = −1) → x mais negativo
          const fd = Math.hypot(lx - s * 24, ly - 12);
          if (fd < fibDiam / 2) v = fd < fibDiam / 2 - 3 ? 350 : 1300;
          if (contrast) {
            // artéria peroneal: posteromedial ao perónio
            if (Math.hypot(lx - s * 20, ly - 23) < 1.6) v = 320;
            // perfurantes (só perna direita): ramo lateral-posterior a 140 e 220 mm da cabeça
            if (s === -1) for (const zp of [-140, -220]) if (Math.abs(z - zp) < 4 && Math.hypot(lx - s * 36, ly - 21) < 1.2) v = 300;
          }
          data[idx] = v;
        }
      }
  }
  return { dims: [nx, ny, nz], spacing: [sp, sp, sp], origin, data, modality: 'CT', description: 'pernas' };
}

describe('fíbula a partir da TAC da perna', () => {
  it('mede o perónio e a zona utilizável', () => {
    const r = analyzeLegCT(legs(false), { side: 'dta.' });
    expect(r.diam.mean).toBeGreaterThan(12);
    expect(r.diam.mean).toBeLessThan(16);
    expect(r.lengthMm).toBeGreaterThan(350);
    expect(r.usable.lengthMm).toBeGreaterThan(200);
    expect(r.contrast).toBe(false);
    expect(r.notes.join(' ')).toMatch(/angio-TC/);
    expect(r.slices[0].center[0]).toBeLessThan(-60); // perónio direito é lateral à tíbia (x mais negativo)
  });
  it('perónio mais fino mede menos', () => {
    const a = analyzeLegCT(legs(false, 10), { side: 'esq.' });
    expect(a.diam.mean).toBeLessThan(12);
  });
  it('com contraste encontra as perfurantes e encaixa a colheita', () => {
    const r = analyzeLegCT(legs(true), { side: 'dta.' });
    console.log(r.perforators, r.notes);
    expect(r.contrast).toBe(true);
    expect(r.perforators.length).toBeGreaterThanOrEqual(2);
    const pos = r.perforators.map((p) => p.fromHeadMm);
    expect(pos.some((p) => Math.abs(p - 140) < 15)).toBe(true);
    expect(pos.some((p) => Math.abs(p - 220) < 15)).toBe(true);
    const fit = harvestFit(r, [40, 35, 30]);
    expect(fit.ok).toBe(true);
    expect(fit.segs.length).toBe(3);
    expect(fit.skinPaddleAtMm).not.toBeNull();
  });
});
