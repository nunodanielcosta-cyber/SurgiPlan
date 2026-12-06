import { describe, expect, it } from 'vitest';
import { strokeDistance, textStrokes } from '../src/core/engrave';
import { cuttingGuide, mergeMeshes, planFibula, planMeshes, toSTL } from '../src/core/fibula';
import { meshStats } from '../src/core/surfaceNets';
import type { Vec3 } from '../src/core/volume';

// arco mandibular (parábola) num plano horizontal, ~ corpo + sínfise
const arcPts = (n = 7): Vec3[] => Array.from({ length: n }, (_, i) => {
  const t = -1 + (2 * i) / (n - 1);
  return [42 * t, -80 + 55 * t * t, -45] as Vec3;
});

describe('fíbula', () => {
  it('reta → 1 segmento, sem cunhas', () => {
    const p = planFibula([[0, 0, 0], [30, 0, 0], [60, 0, 0]], { segments: 0, minSegment: 20, maxDev: 2 });
    expect(p.lengths).toHaveLength(1);
    expect(p.lengths[0]).toBeCloseTo(60, 0);
    expect(p.wedgeAngles).toHaveLength(0);
  });

  it('arco mandibular → segmentos ≥ mínimo, desvio controlado, soma dos ângulos ≈ curvatura', () => {
    const pts = arcPts();
    const p = planFibula(pts, { segments: 0, minSegment: 20, maxDev: 3, maxSegments: 4 });
    expect(p.lengths.length).toBeGreaterThanOrEqual(2);
    expect(p.lengths.length).toBeLessThanOrEqual(4);
    for (const l of p.lengths) expect(l).toBeGreaterThanOrEqual(19.9);
    expect(p.maxDevMm).toBeLessThan(6);
    // curva plana: todas as cunhas com a mesma orientação (rotação ≈ 0°)
    for (const r of p.wedgeRotations) expect(Math.abs(r)).toBeLessThan(1);
    // ângulo total entre as tangentes extremas
    const d0 = [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]], d1 = [pts[6][0] - pts[5][0], pts[6][1] - pts[5][1]];
    const turn = (Math.acos((d0[0] * d1[0] + d0[1] * d1[1]) / Math.hypot(...d0) / Math.hypot(...d1)) * 180) / Math.PI;
    const sum = p.wedgeAngles.reduce((a, b) => a + b, 0);
    expect(sum).toBeGreaterThan(turn * 0.5);
    expect(sum).toBeLessThan(turn * 1.1);
    // mais segmentos → menor desvio
    const p4 = planFibula(pts, { segments: 4, minSegment: 15, maxDev: 0 });
    const p2 = planFibula(pts, { segments: 2, minSegment: 15, maxDev: 0 });
    expect(p4.maxDevMm).toBeLessThan(p2.maxDevMm);
  });

  it('curva não plana → cunhas com rotações diferentes', () => {
    const pts: Vec3[] = [[0, 0, 0], [30, 0, 0], [50, 20, 0], [55, 45, 20], [50, 70, 40]];
    const p = planFibula(pts, { segments: 3, minSegment: 20, maxDev: 0 });
    expect(p.wedgeRotations.length).toBe(2);
    expect(Math.abs(p.wedgeRotations[1] - p.wedgeRotations[0])).toBeGreaterThan(5);
  });

  it('malhas dos segmentos e guia de corte com fendas', () => {
    const p = planFibula(arcPts(), { segments: 3, minSegment: 20, maxDev: 0 });
    const segs = planMeshes(p, 7);
    for (const m of segs) expect(meshStats(m).volume).toBeGreaterThan(0);
    const volSeg = segs.map((m) => meshStats(m).volume);
    // volume de cada segmento ≈ π r² L (cortes oblíquos conservam o volume médio)
    volSeg.forEach((v, i) => expect(v / (Math.PI * 49 * p.lengths[i])).toBeGreaterThan(0.85));
    const g = cuttingGuide(p, { radius: 7, voxel: 0.5 });
    expect(g.cuts).toHaveLength(2 + 2 * p.wedgeAngles.length);
    expect(g.mesh.indices.length).toBeGreaterThan(1000);
    const stl = toSTL(mergeMeshes(segs));
    expect(stl.byteLength).toBe(84 + 50 * (mergeMeshes(segs).indices.length / 3));
  });
});

describe('gravação nos guias', () => {
  it('texto em traços: dígitos e letras dentro da altura pedida', () => {
    const s = textStrokes('12P', 5);
    expect(s.length).toBeGreaterThan(5);
    for (const [a, b, c, d] of s) for (const v of [b, d]) expect(Math.abs(v)).toBeLessThanOrEqual(2.5 + 1e-9);
    expect(strokeDistance(textStrokes('1', 6), 0, 0)).toBeLessThan(0.2); // traço vertical do «1» passa no centro
    expect(strokeDistance(textStrokes('1', 6), 3, 0)).toBeGreaterThan(1);
  });
  it('o guia da fíbula fica com os números escavados (menos volume, mais detalhe)', () => {
    const p = planFibula(arcPts(), { segments: 3, minSegment: 20, maxDev: 0 });
    const plain = cuttingGuide(p, { radius: 7, voxel: 0.4, engrave: false });
    const eng = cuttingGuide(p, { radius: 7, voxel: 0.4 });
    expect(meshStats(eng.mesh).volume).toBeLessThan(meshStats(plain.mesh).volume - 5);
    expect(eng.mesh.indices.length).toBeGreaterThan(plain.mesh.indices.length);
  });
});
