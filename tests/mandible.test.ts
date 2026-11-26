import { describe, expect, it } from 'vitest';
import { makePhantom } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { raymarch, type EditContext, type SurfacePoint } from '../src/core/edits';
import { LABEL_BONE, LABEL_RECON } from '../src/core/labels';
import { cuttingGuideMesh, plateMesh, resectSegment, voxelizeSegments } from '../src/core/mandible';
import { planFibula } from '../src/core/fibula';
import { meshStats } from '../src/core/surfaceNets';
import type { Vec3 } from '../src/core/volume';

describe('mandíbula: osteotomias, guias e placa', () => {
  const vol = makePhantom(1.2);
  const seg = segment(vol, defaultSegParams(vol));
  const ctx: EditContext = { labels: seg.labels, depth: seg.depth, dims: vol.dims, spacing: vol.spacing, origin: vol.origin };
  const pick = { pickable: new Set([LABEL_BONE, LABEL_RECON]) };
  // pontos na face vestibular do corpo mandibular direito (x < 0), de posterior para anterior
  const pts: SurfacePoint[] = [-0.9, -0.7, -0.5, -0.3].map((t) => {
    const c: Vec3 = [46 * t, -80 + 58 * t * t, -46 - 3 * (1 - t * t)];
    let nx = (2 * 58 * t) / 46, ny = -1;
    const l = Math.hypot(nx, ny);
    nx /= l; ny /= l;
    return raymarch(ctx, [c[0] + nx * 40, c[1] + ny * 40, c[2]], [-nx, -ny, 0], pick)!;
  });
  const bone0 = new Uint8Array(seg.labels.length);
  for (let i = 0; i < bone0.length; i++) bone0[i] = seg.labels[i] === LABEL_BONE ? 1 : 0;

  it('pontos na cortical vestibular', () => {
    for (const p of pts) expect(p).not.toBeNull();
  });

  const r = resectSegment(ctx, pts, 22);
  it('ressecção remove só o segmento entre os planos', () => {
    const cm3 = (r.diff.indices.length * 1.2 ** 3) / 1000;
    expect(cm3).toBeGreaterThan(2);
    expect(cm3).toBeLessThan(25);
    // planos aproximadamente perpendiculares ao eixo do corpo mandibular e voltados um para o outro
    const [a, b] = r.planes;
    expect(a.n[0] * b.n[0] + a.n[1] * b.n[1] + a.n[2] * b.n[2]).toBeLessThan(-0.3);
    // nada removido do lado esquerdo nem do crânio
    const [nx, ny] = vol.dims;
    for (const id of r.diff.indices) {
      const i = id % nx, k = Math.floor(id / (nx * ny));
      expect(vol.origin[0] + i * 1.2).toBeLessThan(5);
      expect(vol.origin[2] + k * 1.2).toBeLessThan(-15);
    }
  });

  it('guia de corte: malha fechada, assenta no osso, com fenda', () => {
    const g = cuttingGuideMesh(ctx, bone0, r.planes[0], { h: 0.4 });
    const st = meshStats(g.mesh);
    expect(g.mesh.indices.length).toBeGreaterThan(2000);
    expect(st.volume).toBeGreaterThan(300); // mm³
    expect(st.volume).toBeLessThan(6000);
    expect(g.screws).toHaveLength(3);
  });

  it('fíbula aplicada ao modelo e placa moldada sobre osso + reconstrução', () => {
    const plan = planFibula(pts.map((q) => [q.p[0] - q.n[0] * 7, q.p[1] - q.n[1] * 7, q.p[2] - q.n[2] * 7] as Vec3), { segments: 0, minSegment: 20, maxDev: 3 });
    const d = voxelizeSegments(ctx, plan.joints, 7);
    expect(d.indices.length).toBeGreaterThan(1000);
    const p = plateMesh(ctx, pts, r.planes, { h: 0.35 });
    expect(p.lengthMm).toBeGreaterThan(r.lengthMm + 20);
    expect(p.holes.length).toBeGreaterThan(8);
    expect(meshStats(p.mesh).volume).toBeGreaterThan(0.5 * p.lengthMm * 7 * 2.4 * 0.6);
  });
});
