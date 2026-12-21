import { describe, expect, it } from 'vitest';
import { makePhantomWithStructures, PHANTOM_STRUCTURES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { buildNeckModel } from '../src/core/neckAtlas';
import { accuracyStats, applyCalibration, distanceToStructure, fascialSpaces, modelNeckLevels, normalCdf, removedMask, structuresAtRisk, type AccuracyEntry } from '../src/core/neckModelPlus';
import { LABEL_NONE } from '../src/core/labels';
import type { Vec3 } from '../src/core/volume';

const { volume: vol, structs } = makePhantomWithStructures(1.2);
const seg = segment(vol, defaultSegParams(vol));
const names = new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name]));
const inp = { vol, labels: seg.labels, structs, names, midX: 0, hu: vol.data };
const m = buildNeckModel(inp);
const S = (id: string) => m.structures.find((s) => s.id === id)!;
const [nx, ny] = vol.dims;
const idx = (p: Vec3) => Math.round((p[0] - vol.origin[0]) / vol.spacing[0]) + nx * (Math.round((p[1] - vol.origin[1]) / vol.spacing[1]) + ny * Math.round((p[2] - vol.origin[2]) / vol.spacing[2]));

describe('modelo: marcos sem IA', () => {
  it('mento, gónios, hioide e cricoide só a partir do osso e do ar', () => {
    const m2 = buildNeckModel({ vol, labels: seg.labels, structs: null, names: new Map(), midX: 0 });
    const L = (k: string) => m2.landmarks.find((l) => l.key === k)!;
    const d = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    expect(L('Me').how).toContain('sem IA');
    expect(d(L('Me').pos!, [0, -80, -57.5])).toBeLessThan(5);
    expect(d(L('GoR').pos!, [-46, -22, -49])).toBeLessThan(9);
    expect(d(L('GoL').pos!, [46, -22, -49])).toBeLessThan(9);
    expect(d(L('Hy').pos!, [0, -42, -78])).toBeLessThan(4);
    expect(Math.abs(L('Cr').pos![2] - -123)).toBeLessThan(10);
    expect(m2.structures.length).toBeGreaterThan(80);
  });
});

describe('modelo: variantes', () => {
  it('sem subclávia aberrante no fantoma; bifurcação estimada', () => {
    const v = (id: string) => m.variants.find((x) => x.id === id)!;
    expect(v('lusoria').status).toBe('não detetada');
    expect(v('bif:R').status).toBe('estimada');
    expect(S('rln:R').name).toContain('recorrente');
  });
  it('vaso retroesofágico com contraste → laríngeo direito não recorrente', () => {
    const hu = vol.data.slice();
    const tr = m.landmarks.find((l) => l.key === 'TrCr')!.pos!;
    const pv = m.landmarks.find((l) => l.key === 'PVcr')!.pos!;
    const z0 = tr[2] - 34;
    // tubo oblíquo atrás da traqueia, da esquerda (em baixo) para a direita (em cima)
    for (let z = z0 - 6; z <= z0 + 6; z += 0.6)
      for (let dx = -4; dx <= 4; dx += 0.6)
        for (let dy = -4; dy <= 4; dy += 0.6) {
          if (dx * dx + dy * dy > 16) continue;
          const c: Vec3 = [(z - z0) * -0.3 + dx, (tr[1] + pv[1]) / 2 + 6 + dy, z];
          hu[idx(c)] = 320;
        }
    const m3 = buildNeckModel({ ...inp, hu });
    const lus = m3.variants.find((x) => x.id === 'lusoria')!;
    expect(lus.status, lus.detail).toBe('detetada');
    const r = m3.structures.find((s) => s.id === 'rln:R')!;
    expect(r.name).toContain('NÃO recorrente');
    // sai do vago ao nível da laringe: nada abaixo de 2 cm sob a cricoide
    const cr = m3.landmarks.find((l) => l.key === 'Cr')!.pos!;
    expect(Math.min(...r.pts!.map((p) => p[2]))).toBeGreaterThan(cr[2] - 20);
    // forçado desligado: volta ao recorrente
    const m4 = buildNeckModel({ ...inp, hu, nonRecurrentRight: false });
    expect(m4.structures.find((s) => s.id === 'rln:R')!.name).not.toContain('NÃO');
    const m5 = buildNeckModel({ ...inp, nonRecurrentRight: true });
    expect(m5.variants.find((x) => x.id === 'lusoria')!.status).toBe('forçada');
  });
});

describe('modelo: estruturas em risco', () => {
  it('uma ressecção à volta do recorrente direito põe-no no campo; o esquerdo fica de fora', () => {
    const rln = S('rln:R');
    const c = rln.pts![Math.floor(rln.pts!.length / 2)];
    const diff = { indices: [] as number[], before: [] as number[], after: [] as number[] };
    for (let dz = -10; dz <= 10; dz += 1.2)
      for (let dy = -8; dy <= 8; dy += 1.2)
        for (let dx = -8; dx <= 8; dx += 1.2) {
          const i = idx([c[0] + dx, c[1] + dy, c[2] + dz]);
          if (seg.labels[i] === LABEL_NONE) continue;
          diff.indices.push(i);
          diff.before.push(seg.labels[i]);
          diff.after.push(LABEL_NONE);
        }
    const D = { indices: Int32Array.from(diff.indices), before: Uint8Array.from(diff.before), after: Uint8Array.from(diff.after) };
    const rem = removedMask(seg.labels.length, [D]);
    const rows = structuresAtRisk(m, vol, rem, 5);
    const r = rows.find((x) => x.id === 'rln:R')!;
    expect(r.status).toBe('no campo');
    expect(r.pInField).toBeGreaterThan(0.5);
    expect(rows.find((x) => x.id === 'rln:L')?.status ?? 'afastada').not.toBe('no campo');
    // desfazer (a mesma posição volta a ter tecido) limpa a máscara
    const undo = { indices: D.indices, before: D.after, after: D.before };
    expect(removedMask(seg.labels.length, [D, undo]).some((x) => x)).toBe(false);
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 3);
  });
});

describe('modelo: níveis e espaços fasciais', () => {
  it('níveis I–VI a partir do modelo quando faltam estruturas da IA', () => {
    // só a mandíbula e o tumor: o resto vem do modelo
    const keep = new Set([...names].filter(([, n]) => /mand[ií]bula|tumor/i.test(n)).map(([id]) => id));
    const st2 = structs.map((v) => (keep.has(v) ? v : 0));
    const names2 = new Map([...names].filter(([id]) => keep.has(id)));
    const m2 = buildNeckModel({ vol, labels: seg.labels, structs: st2, names: names2, midX: 0 });
    const { levels, fromModel } = modelNeckLevels(m2, vol, seg.labels, st2, seg.depth, names2, 0);
    expect(fromModel).toContain('Osso hioide');
    expect(fromModel.length).toBeGreaterThanOrEqual(8);
    const keys = [...levels.keys()];
    for (const k of ['IA', 'IIA dta.', 'III esq.', 'IV dta.', 'VI']) expect(keys, k).toContain(k);
  });
  it('espaços com volume, malha e o tumor localizado', () => {
    const sp = fascialSpaces(m, vol, seg.labels, structs, names, 0);
    expect(sp.length).toBe(7);
    for (const s of sp) expect(s.volumeMl, s.id).toBeGreaterThan(0.5);
    expect(sp.find((s) => s.id === 'carotid:R')!.mesh).not.toBeNull();
    const tot = sp.reduce((a, s) => a + s.tumorFrac, 0);
    expect(tot).toBeLessThanOrEqual(1.0001);
    console.log(sp.map((s) => `${s.id} ${s.volumeMl.toFixed(1)} ml tumor ${(100 * s.tumorFrac).toFixed(0)}%`).join(' | '));
  });
});

describe('modelo: registo de exatidão', () => {
  it('erro por estrutura, cobertura 2σ e calibração da incerteza', () => {
    const v = S('vagus:R');
    const p = v.pts![3];
    expect(distanceToStructure(v, p)).toBe(0);
    expect(distanceToStructure(v, [p[0] + 10, p[1], p[2]])).toBeGreaterThan(7);
    const e = (id: string, err: number, sg: number): AccuracyEntry => ({ t: 0, id, name: 'Nervo vago dta.', kind: 'nervo', source: 'relação', errMm: err, sigmaMm: sg });
    const stats = accuracyStats([e('vagus:R', 6, 3), e('vagus:L', 6, 3), e('vagus:R', 6, 3), e('rln:R', 1, 4)]);
    const vs = stats.find((s) => s.base === 'vagus')!;
    expect(vs.n).toBe(3);
    expect(vs.scale).toBeCloseTo(2, 5);
    expect(vs.within2s).toBe(1);
    expect(stats.at(-1)!.base).toBe('*');
    const before = S('vagus:L').sigmaMm;
    const mm = { structures: m.structures.map((s) => ({ ...s, sigma: [...s.sigma] })) };
    const ch = applyCalibration(mm, stats);
    expect(ch).toContain('vagus:L');
    expect(mm.structures.find((s) => s.id === 'vagus:L')!.sigmaMm).toBeCloseTo(before * 2, 5);
    expect(ch).not.toContain('rln:R'); // < 3 registos
  });
});
