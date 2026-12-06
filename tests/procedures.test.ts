import { describe, expect, it } from 'vitest';
import { makePhantomWithStructures, PHANTOM_STRUCTURES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { simulateThyroidectomy, simulateTracheostomy } from '../src/core/neckProcedures';
import { posOf } from '../src/core/hnCommon';
import { thyroidAnalysis } from '../src/core/thyroid';
import { LABEL_NONE } from '../src/core/labels';

const { volume: vol, structs } = makePhantomWithStructures(1.2);
const seg = segment(vol, defaultSegParams(vol));
const names = new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name]));
const inp = { vol, labels: seg.labels, structs, names, midX: 0 };

describe('tiroidectomia simulada', () => {
  it('lobectomia direita remove o lobo direito + istmo e poupa o esquerdo', () => {
    const r = simulateThyroidectomy(inp, { extent: 'lobectomia dta.', central: 'nenhum' });
    const xs = [...r.diff.indices].map((i) => posOf(vol, i)[0]);
    expect(Math.max(...xs)).toBeLessThan(8);
    expect(r.glandLeftMl).toBeGreaterThan(0.3 * (r.glandLeftMl + r.glandRemovedMl));
    expect(r.hypocalcemiaRisk).toBe('baixo');
    expect([...r.diff.after].every((x) => x === LABEL_NONE)).toBe(true);
    console.log(r.notes.join(' | '), r.nerves);
  });
  it('total + central bilateral → risco elevado, traqueia/esófago intactos', () => {
    const rep = thyroidAnalysis(inp);
    const r = simulateThyroidectomy(inp, { extent: 'total', central: 'bilateral', report: rep });
    expect(r.centralMl).toBeGreaterThan(0);
    // só tecido adiposo-ganglionar pré/paratraqueal: músculos e subcutâneo do compartimento ficam
    expect(r.centralMl).toBeLessThan(0.4 * rep.centralMl);
    expect(r.hypocalcemiaRisk).toBe('elevado');
    const keep = new Set([...names].filter(([, n]) => /esófago|carótida|jugular|tronco/i.test(n)).map(([id]) => id));
    expect([...r.diff.indices].some((i) => keep.has(structs[i]))).toBe(false);
    expect(r.notes.join(' ')).toMatch(/estadiada/);
  });
});

describe('traqueotomia simulada', () => {
  it('cirúrgica 2-3: estoma da pele ao lúmen, cânula e istmo', () => {
    const r = simulateTracheostomy(inp, { level: '2-3', technique: 'cirúrgica' });
    console.log(r.notes.join(' | '), r.alerts, r.skinToTracheaMm, r.lumenWidthMm);
    expect(r.diff.indices.length).toBeGreaterThan(50);
    expect(r.skinToTracheaMm).toBeGreaterThan(5);
    expect(r.cannula.idMm).toBeGreaterThanOrEqual(6);
    // o estoma liga a pele ao lúmen: na coluna central já não há tecido entre ambos
    const ys = [...r.diff.indices].map((i) => posOf(vol, i)[1]);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(r.skinToTracheaMm - 3);
  });
  it('percutânea remove menos que a cirúrgica; anel 1-2 avisa estenose', () => {
    const a = simulateTracheostomy(inp, { level: '2-3', technique: 'percutânea' });
    const b = simulateTracheostomy(inp, { level: '2-3', technique: 'cirúrgica' });
    expect(a.diff.indices.length).toBeLessThan(b.diff.indices.length);
    const c = simulateTracheostomy(inp, { level: '1-2', technique: 'cirúrgica' });
    expect(c.alerts.join(' ')).toMatch(/estenose subglótica/);
    expect(c.z).toBeGreaterThan(b.z);
  });
});
