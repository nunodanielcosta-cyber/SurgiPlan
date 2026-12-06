import { describe, expect, it } from 'vitest';
import { registerDeformable, resampleDeformed } from '../src/core/deformable';
import { paramsToTransform, resampleToGrid, volumeCenter } from '../src/core/fusion';
import type { Volume } from '../src/core/volume';

const N = 56, SP = 2;
/** «Cabeça» sintética: elipsoide com três esferas internas; d(p) desloca o conteúdo (mm). */
function make(intensity: (t: number) => number, d: (x: number, y: number, z: number) => [number, number, number], label = false): Volume {
  const data = new Float32Array(N * N * N);
  const o = -((N - 1) * SP) / 2;
  let q = 0;
  for (let k = 0; k < N; k++)
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++, q++) {
        let x = o + i * SP, y = o + j * SP, z = o + k * SP;
        const dd = d(x, y, z);
        x -= dd[0]; y -= dd[1]; z -= dd[2];
        let t = 0; // tecido de fundo
        if ((x / 45) ** 2 + (y / 40) ** 2 + (z / 45) ** 2 > 1) t = -1;
        else if (Math.hypot(x - 15, y, z - 5) < 10) t = 1;
        else if (Math.hypot(x + 18, y + 8, z) < 8) t = 2;
        else if (Math.hypot(x, y - 15, z + 15) < 7) t = 3;
        data[q] = label ? (t === 1 ? 1 : 0) : intensity(t);
      }
  return { dims: [N, N, N], spacing: [SP, SP, SP], origin: [o, o, o], data, modality: 'CT', description: '' } as Volume;
}
const none = () => [0, 0, 0] as [number, number, number];
// deformação suave (até ~6 mm), como flexão do pescoço
const warpD = (x: number, _y: number, z: number): [number, number, number] => [4 * Math.sin(z / 25), 3 * Math.cos(x / 30), 5 * Math.sin((x + z) / 40)];
const ct = (t: number) => [ -1000, 40, 1200, 300, 80][t + 1];
const mr = (t: number) => [0, 300, 60, 900, 500][t + 1]; // outra modalidade: contraste diferente e invertido no osso

const dice = (a: Float32Array, b: Float32Array) => {
  let i = 0, sa = 0, sb = 0;
  for (let q = 0; q < a.length; q++) {
    const x = a[q] > 0.5, y = b[q] > 0.5;
    if (x) sa++;
    if (y) sb++;
    if (x && y) i++;
  }
  return (2 * i) / (sa + sb);
};

describe('registo deformável multimodal', () => {
  it('recupera uma deformação suave entre «TAC» e «RM»', () => {
    const fixed = make(ct, none);
    const moving = make(mr, warpD);
    const movingLabel = make(ct, warpD, true);
    const fixedLabel = make(ct, none, true);
    const T = paramsToTransform([0, 0, 0, 0, 0, 0], volumeCenter(fixed));
    const t0 = Date.now();
    const r = registerDeformable(fixed, moving, T, { gridMm: 3 });
    console.log('ms', Date.now() - t0, 'sim', r.simBefore.toFixed(3), '→', r.simAfter.toFixed(3), 'max', r.maxDispMm.toFixed(1), 'médio', r.meanDispMm.toFixed(1));
    const rigidOnly = resampleToGrid(movingLabel, fixed, T, 0);
    const deformed = resampleDeformed(movingLabel, fixed, T, r.field, 0);
    const d0 = dice(rigidOnly, fixedLabel.data), d1 = dice(deformed, fixedLabel.data);
    console.log('Dice rígido', d0.toFixed(3), '→ deformável', d1.toFixed(3));
    expect(r.simAfter).toBeGreaterThan(r.simBefore);
    expect(d1).toBeGreaterThan(d0 + 0.05);
    expect(d1).toBeGreaterThan(0.85);
  });
  it('sem deformação não inventa deslocamentos', () => {
    const fixed = make(ct, none), moving = make(mr, none);
    const r = registerDeformable(fixed, moving, paramsToTransform([0, 0, 0, 0, 0, 0], volumeCenter(fixed)), { gridMm: 3, iterations: 30 });
    expect(r.meanDispMm).toBeLessThan(1);
  });
});
