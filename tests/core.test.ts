import { describe, expect, it } from 'vitest';
import { surfaceNets, meshStats } from '../src/core/surfaceNets';
import { meshLabel } from '../src/core/meshing';
import { chamferDistance, defaultSegParams, segment } from '../src/core/segmentation';
import { makePhantom } from '../src/core/phantom';
import {
  LABEL_AIR, LABEL_BONE, LABEL_FAT, LABEL_NONE, LABEL_RECON, LABEL_SKIN, LABEL_SOFT,
} from '../src/core/labels';
import {
  carveIncision, densifyOnSurface, estimateMidX, raymarch, regionEdit, undoDiff, type EditContext,
} from '../src/core/edits';
import type { Dims, Vec3 } from '../src/core/volume';

describe('surfaceNets', () => {
  it('reconstrói uma esfera com volume e área corretos e normais exteriores', () => {
    const n = 48;
    const dims: Dims = [n, n, n];
    const f = new Float32Array(n * n * n);
    const R = 15, c = (n - 1) / 2;
    for (let k = 0; k < n; k++)
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) f[i + n * (j + n * k)] = R - Math.hypot(i - c, j - c, k - c);
    const m = surfaceNets(f, dims, 0, [0, 0, 0], [1, 1, 1]);
    const { volume, area } = meshStats(m);
    expect(volume / ((4 / 3) * Math.PI * R ** 3)).toBeGreaterThan(0.97);
    expect(volume / ((4 / 3) * Math.PI * R ** 3)).toBeLessThan(1.03);
    expect(area / (4 * Math.PI * R * R)).toBeGreaterThan(0.95);
    expect(area / (4 * Math.PI * R * R)).toBeLessThan(1.12);
    // normal do 1.º vértice aponta para fora
    const p: Vec3 = [m.positions[0] - c, m.positions[1] - c, m.positions[2] - c];
    const dotp = p[0] * m.normals[0] + p[1] * m.normals[1] + p[2] * m.normals[2];
    expect(dotp).toBeGreaterThan(0);
  });
});

describe('chamferDistance', () => {
  it('aproxima a distância euclidiana', () => {
    const n = 21;
    const seed = new Uint8Array(n * n * n);
    seed[10 + n * (10 + n * 10)] = 1;
    const d = chamferDistance(seed, [n, n, n], [1, 1, 1]);
    expect(d[20 + n * (10 + n * 10)]).toBeCloseTo(10, 5);
    const diag = d[20 + n * (20 + n * 20)];
    expect(Math.abs(diag - Math.sqrt(300))).toBeLessThan(0.1);
  });
});

describe('fantoma + segmentação + edição', () => {
  const vol = makePhantom(2.0);
  const t0 = Date.now();
  const seg = segment(vol, defaultSegParams(vol));
  const segMs = Date.now() - t0;
  const ctx: EditContext = { labels: seg.labels, depth: seg.depth, dims: vol.dims, spacing: vol.spacing, origin: vol.origin };
  const count = (id: number) => seg.labels.reduce((a, l) => a + (l === id ? 1 : 0), 0);

  it('classifica todos os planos', () => {
    for (const id of [LABEL_SKIN, LABEL_FAT, LABEL_SOFT, LABEL_BONE, LABEL_AIR]) expect(count(id)).toBeGreaterThan(100);
    expect(segMs).toBeLessThan(30000);
  });

  it('a via aérea é interior (não ligada ao exterior pelas narinas)', () => {
    // centro da traqueia
    const k = Math.round((-130 - vol.origin[2]) / vol.spacing[2]);
    const j = Math.round((-26 - vol.origin[1]) / vol.spacing[1]);
    const i = Math.round((0 - vol.origin[0]) / vol.spacing[0]);
    expect(seg.labels[i + vol.dims[0] * (j + vol.dims[1] * k)]).toBe(LABEL_AIR);
  });

  it('a pele é a primeira superfície atingida por um raio frontal', () => {
    const hit = raymarch(ctx, [0, -300, 0], [0, 1, 0], { pickable: new Set([1, 2, 3, 4, 5, 6]) });
    expect(hit).not.toBeNull();
    expect(hit!.n[1]).toBeLessThan(-0.5); // normal aponta para anterior
    const id = Math.round((hit!.p[0] - vol.origin[0]) / 2) + vol.dims[0] * (Math.round((hit!.p[1] + 1 - vol.origin[1]) / 2) + vol.dims[1] * Math.round((hit!.p[2] - vol.origin[2]) / 2));
    expect(seg.labels[id]).toBe(LABEL_SKIN);
  });

  it('gera malhas fechadas por tecido', () => {
    const m = meshLabel(seg.labels, vol.dims, vol.spacing, vol.origin, [LABEL_BONE], 1);
    expect(m.indices.length).toBeGreaterThan(1000);
    const st = meshStats(m);
    expect(st.volume).toBeGreaterThan(0);
  });

  it('incisão corta pele e gordura, poupa osso e pode ser desfeita', () => {
    const pick = { pickable: new Set([1, 2, 3, 4, 5, 6]) };
    // incisão cervical transversa
    const a = raymarch(ctx, [-30, -300, -115], [0, 1, 0], pick)!;
    const b = raymarch(ctx, [30, -300, -115], [0, 1, 0], pick)!;
    const path = densifyOnSurface(ctx, [a, b], 1, pick);
    expect(path.length).toBeGreaterThan(20);
    const before = seg.labels.slice();
    const t0 = Date.now();
    const d = carveIncision(ctx, path, { widthTop: 6, widthBottom: 2, depth: 12, stopAtBone: true });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(d.indices.length).toBeGreaterThan(50);
    expect([...d.before].some((l) => l === LABEL_SKIN)).toBe(true);
    expect([...d.before].some((l) => l === LABEL_BONE)).toBe(false);
    const t1 = Date.now();
    undoDiff(seg.labels, d);
    let same = true;
    for (let i = 0; i < before.length; i++) if (before[i] !== seg.labels[i]) same = false;
    expect(same).toBe(true);
    expect(Date.now() - t1).toBeLessThan(500);
  });

  it('ressecção + reconstrução por espelho preenche o defeito', () => {
    const pick = { pickable: new Set([1, 2, 3, 4, 5, 6]) };
    // região na hemimandíbula direita (x negativo)
    const pts = ([[-45, -40], [-25, -40], [-25, -60], [-45, -60]] as [number, number][]).map(([x, z]) =>
      raymarch(ctx, [x, -300, z], [0, 1, 0], pick)!,
    );
    const rem = regionEdit(ctx, pts, { depth: 40, tissues: new Set([LABEL_BONE]), mode: 'remove' });
    expect(rem.indices.length).toBeGreaterThan(10);
    const midX = estimateMidX(ctx);
    expect(Math.abs(midX)).toBeLessThan(3);
    const rec = regionEdit(ctx, pts, { depth: 40, tissues: new Set([LABEL_BONE]), mode: 'mirror', midX });
    expect(rec.indices.length).toBeGreaterThan(rem.indices.length * 0.5);
    expect([...rec.after].every((l) => l === LABEL_RECON)).toBe(true);
    expect([...rec.before].every((l) => l === LABEL_NONE)).toBe(true);
    undoDiff(seg.labels, rec);
    undoDiff(seg.labels, rem);
  });
});
