import { describe, expect, it } from 'vitest';
import { accuracy, sliceSpacingFromPositions, volumeUncertainty } from '../src/core/accuracy';

describe('incerteza das medições', () => {
  it('distância entre cortes pela mediana, com cortes repetidos e um em falta', () => {
    expect(sliceSpacingFromPositions([0, 1.25, 2.5, 2.5, 3.75, 6.25])).toBeCloseTo(1.25);
    expect(sliceSpacingFromPositions([5])).toBeUndefined();
  });
  it('voxel efetivo é o maior entre trabalho, píxel e corte', () => {
    const a = accuracy({ workSpacing: [0.8, 0.8, 0.8], pixelMm: 0.5, sliceMm: 3 });
    expect(a.effMm).toBe(3);
    expect(a.distanceMm).toBe(3);
  });
  it('volume: esfera de 10 mm de raio com voxel de 1 mm → ±15 %', () => {
    const acc = accuracy({ workSpacing: [1, 1, 1] });
    const v = (4 / 3) * Math.PI * 1000;
    expect(volumeUncertainty(v, acc)).toBeCloseTo(0.15, 3);
    // estruturas maiores têm erro relativo menor
    expect(volumeUncertainty(8 * v, acc)).toBeCloseTo(0.075, 3);
  });
});
