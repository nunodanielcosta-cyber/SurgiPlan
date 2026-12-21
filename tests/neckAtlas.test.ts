import { describe, expect, it } from 'vitest';
import { makePhantomWithStructures, PHANTOM_STRUCTURES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { buildNeckModel, fitWarp, modelStructureVoxels, ATLAS, type ModelStructure } from '../src/core/neckAtlas';
import { sphereVoxels } from '../src/core/hnCommon';
import type { Vec3 } from '../src/core/volume';

const { volume: vol, structs } = makePhantomWithStructures(1.2);
const seg = segment(vol, defaultSegParams(vol));
const names = new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name]));
const inp = { vol, labels: seg.labels, structs, names, midX: 0 };
const d = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const at = (st: ModelStructure, z: number) => st.pts!.reduce((b, p) => (Math.abs(p[2] - z) < Math.abs(b[2] - z) ? p : b));

describe('thin-plate spline', () => {
  it('interpola os marcos e reproduz transformações afins', () => {
    const src: Vec3[] = [[0, 0, 0], [50, 0, 0], [0, 50, 0], [0, 0, 50], [30, 30, 30], [-20, 10, 40]];
    const A = (p: Vec3): Vec3 => [1.1 * p[0] + 0.1 * p[1] + 5, 0.9 * p[1] - 3, 1.05 * p[2] + 0.05 * p[0] + 2];
    const w = fitWarp(src, src.map(A));
    for (const p of [[10, 20, 30], [-40, 5, 0], [25, -10, 60]] as Vec3[]) expect(d(w.apply(p), A(p))).toBeLessThan(1e-6);
    const dst = src.map((p, i) => (i === 4 ? ([p[0] + 6, p[1], p[2]] as Vec3) : p));
    const w2 = fitWarp(src, dst);
    dst.forEach((q, i) => expect(d(w2.apply(src[i]), q)).toBeLessThan(1e-6));
  });
});

describe('modelo anatómico do pescoço no fantoma', () => {
  const m = buildNeckModel(inp);
  const S = (id: string) => m.structures.find((s) => s.id === id)!;
  it('encontra os marcos ósseos, cartilagíneos, da coluna, pele e traqueia', () => {
    const L = (k: string) => m.landmarks.find((l) => l.key === k)!;
    console.log(m.landmarks.map((l) => `${l.key}:${l.pos ? l.pos.map((x) => x.toFixed(0)).join(',') : '—'}${l.looMm !== undefined ? '(' + l.looMm.toFixed(0) + ')' : ''}`).join(' '), 'LOO', m.looMeanMm?.toFixed(1), m.looMaxMm?.toFixed(1));
    expect(d(L('Me').pos!, [0, -80, -57.5])).toBeLessThan(4);
    expect(d(L('GoR').pos!, [-46, -22, -49])).toBeLessThan(8);
    expect(d(L('Hy').pos!, [0, -42, -78])).toBeLessThan(3);
    expect(d(L('Cr').pos!, [0, -38.5, -123])).toBeLessThan(4);
    expect(L('TN').pos![2]).toBeGreaterThan(-92);
    expect(L('PVhy').pos![1]).toBeCloseTo(17, -1);
    expect(L('TrCr').pos).not.toBeNull();
    expect(L('SkLatHyR').pos![0]).toBeLessThan(-45);
    expect(m.looMeanMm).not.toBeNull();
  });
  it('a imagem manda: carótidas, jugulares, ECM e tiroide vêm do doente', () => {
    for (const id of ['cca:R', 'ijv:L', 'scm:R', 'thy:L', 'smg:R', 'par:L', 'hyoid', 'cric'])
      expect(S(id).source, id).toBe('imagem');
    expect(m.imageAnchors.length).toBeGreaterThan(5);
  });
  it('vago entre a carótida e a jugular, atrás', () => {
    for (const s of ['R', 'L']) {
      const v = S(`vagus:${s}`);
      expect(v.source).toBe('relação');
      const p = at(v, -100), sg = s === 'R' ? -1 : 1;
      // carótida (±25, −7) e jugular (±37, +3) do fantoma
      expect(p[0] * sg).toBeGreaterThan(25);
      expect(p[0] * sg).toBeLessThan(37);
      expect(p[1]).toBeGreaterThan(-3);
    }
  });
  it('recorrente no sulco traqueoesofágico', () => {
    const r = S('rln:R');
    expect(r.source).toBe('relação');
    const p = at(r, -140);
    expect(Math.hypot(p[0], p[1] + 26)).toBeLessThan(18);
    expect(p[1]).toBeGreaterThan(-26);
    expect(p[0]).toBeLessThan(0);
  });
  it('paratiroides atrás do lobo da tiroide; marginal sob o bordo da mandíbula', () => {
    const ps = S('ptS:L');
    expect(ps.source).toBe('relação');
    expect(ps.pts![0][1]).toBeGreaterThan(-26); // posterior ao centro do lobo (y −30)
    const mm = S('mmn:R');
    expect(mm.source).toBe('relação');
    expect(Math.min(...mm.pts!.map((p) => p[2]))).toBeLessThan(-52);
  });
  it('incerteza: relação < atlas longe das âncoras; tudo dentro do corpo', () => {
    expect(S('vagus:R').sigmaMm).toBeLessThanOrEqual(4);
    expect(S('bp:L').sigmaMm).toBeGreaterThan(S('vagus:L').sigmaMm);
    expect(m.structures.filter((s) => !s.pts).length).toBe(0);
    expect(m.structures.length).toBe(ATLAS.length);
  });
  it('tumor sobre o vago: o nervo é deslocado para fora e assinalado', () => {
    const st = structs.slice();
    const tid = 99;
    for (const i of sphereVoxels(vol, [-31, 0, -100], 9)) st[i] = tid;
    const nm = new Map(names);
    nm.set(tid, 'Tumor cervical');
    const m2 = buildNeckModel({ ...inp, structs: st, names: nm });
    const v = m2.structures.find((s) => s.id === 'vagus:R')!;
    expect(v.inTumor).toBe(true);
    expect(v.displaced).toBe(true);
    expect(v.tumorMinMm).toBe(0);
    expect(Math.min(...v.pts!.map((p) => d(p, [-31, 0, -100])))).toBeGreaterThan(9);
    const m3 = buildNeckModel({ ...inp, structs: st, names: nm, tumorDisplaces: false });
    expect(m3.structures.find((s) => s.id === 'vagus:R')!.displaced).toBe(false);
  });
  it('sem estruturas: pede marcos; com marcos à mão constrói', () => {
    // sem IA, os marcos vêm do osso; sem osso (etiquetas sem BONE) pede marcos
    const noBone = seg.labels.map((l) => (l === 4 ? 3 : l));
    expect(() => buildNeckModel({ ...inp, labels: noBone, structs: null, names: new Map() })).toThrow(/marco/);
    const m4 = buildNeckModel({ ...inp, structs: null, names: new Map(), manual: { Me: [0, -80, -57], GoR: [-46, -22, -49], GoL: [46, -22, -49], Hy: [0, -42, -78], Cr: [0, -38, -123] } });
    expect(m4.landmarks.filter((l) => l.source === 'manual').length).toBe(5);
    // a coluna e a pele passam a ser encontradas a partir dos níveis marcados
    expect(m4.landmarks.find((l) => l.key === 'PVhy')!.source).toBe('auto');
    expect(m4.structures.every((s) => s.source !== 'imagem')).toBe(true);
    expect(m4.warnings.join(' ')).toMatch(/IA/);
  });
  it('converte uma estrutura em voxels', () => {
    const v = modelStructureVoxels(vol, S('vagus:R'));
    expect(v.length).toBeGreaterThan(50);
    const g = modelStructureVoxels(vol, S('ptI:R'));
    expect(g.length).toBeGreaterThan(3);
  });
});
