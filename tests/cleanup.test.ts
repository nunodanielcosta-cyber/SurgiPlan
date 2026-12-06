import { describe, expect, it } from 'vitest';
import { cleanStructure, structureBoxes } from '../src/core/cleanup';

describe('limpeza pós-IA', () => {
  it('remove ilhas pequenas, mantém o par e preenche buracos sem roubar outras estruturas', () => {
    const dims: [number, number, number] = [40, 30, 30];
    const s = new Uint8Array(40 * 30 * 30);
    const at = (i: number, j: number, k: number) => i + 40 * (j + 30 * k);
    for (let k = 0; k < 30; k++)
      for (let j = 0; j < 30; j++)
        for (let i = 0; i < 40; i++) {
          // duas «glândulas» (esfera r 6) com buraco central (r 2)
          for (const cx of [10, 30]) {
            const r = Math.hypot(i - cx, j - 15, k - 15);
            if (r <= 6 && r > 2) s[at(i, j, k)] = 4;
          }
        }
    s[at(10, 15, 15)] = 9; // outra estrutura dentro do buraco: fica
    s[at(20, 2, 2)] = 4; // ilha de 1 voxel
    s[at(20, 3, 2)] = 4;
    const box = structureBoxes(s, dims).get(4)!;
    const r = cleanStructure(s, dims, [1, 1, 1], 4, box, { minMm3: 10 });
    expect(r.removedIslands).toBe(1);
    expect(r.keptComponents).toBe(2);
    expect(s[at(20, 2, 2)]).toBe(0);
    expect(r.filledVoxels).toBeGreaterThan(40);
    expect(s[at(30, 15, 15)]).toBe(4);
    expect(s[at(10, 15, 15)]).toBe(9);
  });
});
