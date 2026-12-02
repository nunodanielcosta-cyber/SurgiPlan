import { describe, expect, it } from 'vitest';
import { makePhantomWithStructures, PHANTOM_STRUCTURES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { marginMask, rasterTube, resectWithMargin } from '../src/core/oncology';
import {
  analyzeDefect, estimatePivot, flapReach, FREE_FLAPS, geodesicFrom, nearestVertex, PEDICLED_FLAPS, reachZone, recipientVessels, suggestReconstruction,
} from '../src/core/reconstruction';
import { meshBody } from '../src/core/meshing';
import type { EditContext } from '../src/core/edits';
import type { Vec3 } from '../src/core/volume';

describe('geodésicas', () => {
  it('numa grelha plana a distância geodésica aproxima a euclidiana', () => {
    const n = 41, pos: number[] = [], idx: number[] = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) pos.push(i, j, 0);
    for (let j = 0; j < n - 1; j++)
      for (let i = 0; i < n - 1; i++) {
        const a = i + n * j;
        idx.push(a, a + 1, a + n, a + 1, a + n + 1, a + n);
      }
    const mesh = { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
    const s = nearestVertex(mesh, [20, 20, 0]);
    const d = geodesicFrom(mesh, s);
    expect(d[s]).toBe(0);
    expect(d[40 + n * 20]).toBeCloseTo(20, 0); // em linha reta ao longo da aresta
    const diag = d[40 + n * 40]; // diagonal: √2·20 ≈ 28,3 (Dijkstra nas arestas com diagonais dá exato)
    expect(diag).toBeGreaterThan(28);
    expect(diag).toBeLessThan(31);
    const lim = geodesicFrom(mesh, s, 5);
    expect(Number.isFinite(lim[0])).toBe(false);
    const zone = reachZone(mesh, d, 10);
    expect(zone.indices.length).toBeGreaterThan(0);
  });
});

describe('reconstrução (fantoma)', () => {
  const { volume: vol, structs } = makePhantomWithStructures(1.2);
  const seg = segment(vol, defaultSegParams(vol));
  const names = new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name]));
  const idOf = (n: string) => PHANTOM_STRUCTURES.findIndex((s) => s.name === n) + 1;
  const ctx: EditContext = { labels: seg.labels, depth: seg.depth, dims: vol.dims, spacing: vol.spacing, origin: vol.origin };
  const midX = 0;

  it('catálogos completos', () => {
    expect(PEDICLED_FLAPS.find((f) => f.key === 'pmmc')!.name).toMatch(/peitoral/i);
    expect(PEDICLED_FLAPS.length).toBeGreaterThanOrEqual(8);
    expect(FREE_FLAPS.some((f) => f.key === 'fibula')).toBe(true);
  });

  it('defeito composto (pele + osso) na mandíbula esquerda → fíbula; pivô da a. facial; vasos recetores', () => {
    const before = seg.labels.slice();
    // "tumor" no corpo mandibular esquerdo até à pele
    const s2 = structs.slice();
    for (const i of rasterTube(vol, [[34, -50, -45], [46, -50, -45]], 10)) s2[i] = 200;
    const { mask } = marginMask(ctx, s2, new Set([200]), 8);
    const diff = resectWithMargin(ctx, mask, { includeBone: true, includeSkin: true });
    const d = analyzeDefect(vol, seg.labels, [diff], midX)!;
    expect(d.side).toBe('esq.');
    expect(d.boneVolumeCm3).toBeGreaterThan(0.5);
    expect(d.boneLengthMm).toBeGreaterThan(25);
    expect(d.skinAreaCm2).toBeGreaterThan(1);
    const sug = suggestReconstruction(d);
    expect(sug[0].flap).toMatch(/Fíbula/);

    const piv = estimatePivot('facial-mandibula', vol, structs, names, 'esq.', midX)!;
    expect(piv).not.toBeNull();
    expect(piv.point[0]).toBeGreaterThan(20);

    const vessels = recipientVessels(vol, structs, names, d);
    expect(vessels.length).toBeGreaterThan(0);
    const jug = vessels.find((v) => v.name === 'Veia jugular interna esq.')!;
    expect(jug.distMm).toBeLessThan(vessels.find((v) => v.name === 'Veia jugular interna dta.')!.distMm);

    // alcance de um submentoniano: geodésicas na pele (malha corporal após a ressecção)
    const body = meshBody(seg.labels, vol.dims, vol.spacing, vol.origin, 1).mesh;
    const s = nearestVertex(body, piv.point as Vec3);
    const dist = geodesicFrom(body, s, 400);
    const sub = PEDICLED_FLAPS.find((f) => f.key === 'submental')!;
    const r = flapReach(vol, piv.point, d, sub, { mesh: body, dist });
    expect(r.straightMm).toBeGreaterThan(5);
    expect(r.neededMm).toBeGreaterThan(r.straightMm);
    expect(r.availableMm).toBe(sub.pedicleMm + sub.paddleL);
    seg.labels.set(before);
    void idOf;
  });

  it('defeito pequeno de partes moles → antebraço radial', () => {
    const before = seg.labels.slice();
    const { mask } = marginMask(ctx, structs, new Set([idOf('Tumor (fantoma)')]), 5);
    const diff = resectWithMargin(ctx, mask, { includeBone: false, includeSkin: false });
    const d = analyzeDefect(vol, seg.labels, [diff], midX)!;
    expect(d.boneVolumeCm3).toBe(0);
    expect(suggestReconstruction(d)[0].flap).toBe('Antebraço radial');
    seg.labels.set(before);
  });
});
