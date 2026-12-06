import { describe, expect, it } from 'vitest';
import { chamferDistance } from '../src/core/segmentation';
import type { Dims, Vec3 } from '../src/core/volume';

describe('distância recortada', () => {
  it('é idêntica à distância no volume inteiro', () => {
    const dims: Dims = [70, 60, 50];
    const sp: Vec3 = [0.8, 0.9, 1.5];
    const n = dims[0] * dims[1] * dims[2];
    let seedR = 7;
    const rnd = () => ((seedR = (seedR * 16807) % 2147483647) / 2147483647);
    for (const maxD of [3, 8, 15]) {
      const seed = new Uint8Array(n);
      // bolha + pontos soltos numa região pequena
      for (let k = 20; k < 30; k++) for (let j = 25; j < 33; j++) for (let i = 30; i < 40; i++) if (rnd() < 0.3) seed[i + dims[0] * (j + dims[1] * k)] = 1;
      const cropped = chamferDistance(seed, dims, sp, maxD);
      const full = chamferDistance(seed, dims, sp, Infinity).map((x) => Math.min(x, maxD));
      let maxDiff = 0;
      for (let i = 0; i < n; i++) maxDiff = Math.max(maxDiff, Math.abs(cropped[i] - full[i]));
      expect(maxDiff).toBeLessThan(1e-4);
    }
  });
  it('sem sementes devolve maxDist em todo o lado', () => {
    const d = chamferDistance(new Uint8Array(1000), [10, 10, 10], [1, 1, 1], 5);
    expect(Math.min(...d)).toBe(5);
  });
});

describe('análises em segundo plano', () => {
  it('sem workers corre no processo principal e regista o tempo', async () => {
    const { AnalysisClient } = await import('../src/worker/analysisClient');
    const { makePhantomWithStructures, PHANTOM_STRUCTURES } = await import('../src/core/phantom');
    const { defaultSegParams, segment } = await import('../src/core/segmentation');
    const { sphereVoxels } = await import('../src/core/hnCommon');
    const { volume: vol, structs } = makePhantomWithStructures(1.5);
    const seg = segment(vol, defaultSegParams(vol));
    for (const i of sphereVoxels(vol, [-25, -14, -100], 8)) structs[i] = 18;
    const times: string[] = [];
    const c = new AnalysisClient({
      volume: () => vol, labels: () => seg.labels, structs: () => structs, depth: () => seg.depth,
      names: () => new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name])), midX: () => 0,
      onTime: (n, _ms, where) => times.push(`${n}:${where}`),
    });
    const r = await c.run('salvage', { previousMl: null, intervalDays: null, priorRT: true });
    expect(r.carotid.length).toBe(2);
    expect(times).toEqual(['salvage:principal']);
    const lv = await c.run('neckLevels', undefined as never);
    expect(lv.size).toBeGreaterThan(4);
  });
});
