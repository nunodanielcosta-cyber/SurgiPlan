import { describe, expect, it } from 'vitest';
import { combineDoses, toEQD2 } from '../src/core/rtdose';

describe('soma de doses e EQD2', () => {
  it('70 Gy em 35 frações = 70 Gy EQD2 (2 Gy por fração)', () => {
    expect(toEQD2(Float32Array.of(70), 35, 10)[0]).toBeCloseTo(70, 4);
    expect(toEQD2(Float32Array.of(70), 35, 3)[0]).toBeCloseTo(70, 4);
  });
  it('hipofracionado: 30 Gy em 5 fr. (6 Gy/fr.) com α/β 3 = 54 Gy EQD2', () => {
    expect(toEQD2(Float32Array.of(30), 5, 3)[0]).toBeCloseTo(54, 4);
    expect(toEQD2(Float32Array.of(30), 5, 10)[0]).toBeCloseTo(40, 4);
  });
  it('reirradiação: cada curso convertido e somado', () => {
    const a = Float32Array.of(70, 0, 20), b = Float32Array.of(30, 30, 0);
    const s = combineDoses([{ data: a, fractions: 35 }, { data: b, fractions: 5 }], 'EQD2', 3);
    expect(s[0]).toBeCloseTo(70 + 54, 3);
    expect(s[1]).toBeCloseTo(54, 3);
    // 20 Gy em 35 fr. (0,57 Gy/fr.) vale menos de 20 Gy EQD2
    expect(s[2]).toBeLessThan(20);
    const f = combineDoses([{ data: a, fractions: 35 }, { data: b, fractions: 5 }], 'física');
    expect([...f]).toEqual([100, 30, 20]);
  });
});
