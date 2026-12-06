import { describe, expect, it } from 'vitest';
import { makePhantomWithStructures, PHANTOM_STRUCTURES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { airwayReport } from '../src/core/airway';
import {
  applyResection, classifyPoint, endoscopePath, exposure, extensionAdvice, larynxFrame, pharynxDefect, resectionMargin, resectionMask, resectionOptions,
  stageT, stomaPlan, tumorExtent, tumorIdsFrom, type ClinicalInput, type TumorExtent,
} from '../src/core/larynx';

const { volume: vol, structs } = makePhantomWithStructures(1.2);
const seg = segment(vol, defaultSegParams(vol));
const names = new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name]));
const inp = { vol, labels: seg.labels, structs, names, midX: 0 };
const clin: ClinicalInput = { mobility: 'normal', arytenoidFixed: false, priorRT: false, lungOk: true };
const f = larynxFrame(inp)!;
const tIds = tumorIdsFrom(names);
const e = tumorExtent(inp, f, tIds)!;

describe('laringe e hipofaringe — referências no fantoma', () => {
  it('hioide, cartilagens e plano glótico', () => {
    expect(f).toBeTruthy();
    expect(f.missing).toEqual([]);
    expect(f.hyoidZ).toBeCloseTo(-78, 0);
    expect(f.notchZ).toBeGreaterThan(-90);
    expect(Math.abs(f.cricoidBottomZ + 126)).toBeLessThan(2);
    // glote entre a incisura e o bordo inferior da tiroide
    expect(f.zg).toBeGreaterThan(-108);
    expect(f.zg).toBeLessThan(-94);
    // a parede posterior do lúmen não salta para o ar do esófago
    for (const s of f.slices.filter((s) => s.measured && s.z < f.cricoidBottomZ)) expect(s.yPost).toBeLessThan(-14);
  });

  it('subsítios', () => {
    const s = f.slices.find((x) => Math.abs(x.z - (f.zg + 10)) < 0.7)!;
    expect(classifyPoint(f, [0, s.yAnt + 2, f.zg + 10])).toBe('supraglote');
    expect(classifyPoint(f, [0, s.yAnt + 2, f.zg - 2])).toBe('glote');
    expect(classifyPoint(f, [0, s.yAnt + 2, f.zg - 12])).toBe('subglote');
    expect(classifyPoint(f, [-12, s.yPostLar + 3, f.zg + 10])).toBe('seio piriforme direito');
    expect(classifyPoint(f, [12, s.yPostLar + 3, f.zg + 10])).toBe('seio piriforme esquerdo');
    expect(classifyPoint(f, [0, f.slices[0].yPost + 6, f.cricoidBottomZ - 10])).toBe('esófago cervical');
  });
});

describe('laringe — tumor do fantoma', () => {
  it('extensão e estadiamento T', () => {
    expect(e.bySubsite.map((s) => s.subsite)).toEqual(expect.arrayContaining(['supraglote', 'glote']));
    expect(e.side).toBe('direito');
    expect(e.anteriorCommissure).toBe(true);
    expect(e.toCricoidBottomMm).toBeGreaterThan(10);
    const t = stageT(e, clin);
    expect(['T1', 'T2', 'T3']).toContain(t.t);
    expect(t.caveats.length).toBeGreaterThan(0);
    // corda fixa → T3
    expect(stageT(e, { ...clin, mobility: 'fixa' }).t).toBe('T3');
  });

  it('opções de laringectomia com critérios', () => {
    const opts = resectionOptions(e, clin, null);
    expect(opts.find((o) => o.key === 'total')!.verdict).toBe('possível');
    // tumor transglótico com comissura anterior: cordectomia não indicada
    expect(opts.find((o) => o.key === 'cordectomia')!.verdict).toBe('não indicada');
    // com aritenoide fixa as parciais deixam de ser possíveis
    const fixed = resectionOptions(e, { ...clin, arytenoidFixed: true }, null);
    for (const k of ['supraglotica', 'chep', 'chp', 'hemilaringectomia'] as const) expect(fixed.find((o) => o.key === k)!.verdict).not.toBe('possível');
    for (const o of opts) expect(o.criteria.length).toBeGreaterThan(0);
  });

  it('extensões e esvaziamento', () => {
    const ex = extensionAdvice(e, f, stageT(e, clin));
    expect(ex.lines.length).toBeGreaterThan(1);
    expect(ex.neckLevels).toMatch(/II/);
  });

  it('ressecções: volume, margem e defeito faríngeo', () => {
    const vols: Record<string, number> = {};
    for (const key of ['cordectomia', 'total', 'total-faringe-parcial', 'faringolaringectomia'] as const) {
      const m = resectionMask(inp, f, key, 'direito', e);
      let n = 0;
      for (const v of m) n += v;
      vols[key] = n;
    }
    expect(vols.cordectomia).toBeLessThan(vols.total);
    expect(vols.total).toBeLessThan(vols['total-faringe-parcial']);
    expect(vols['total-faringe-parcial']).toBeLessThan(vols.faringolaringectomia);
    const total = resectionMask(inp, f, 'total', 'direito', e);
    const mg = resectionMargin(inp, total, tIds);
    expect(mg.covered).toBe(100);
    expect(mg.marginMm).toBeGreaterThan(3);
    const d1 = pharynxDefect(vol, f, total, false);
    expect(d1.circumferential).toBe(false);
    expect(d1.remainingMm).toBeGreaterThan(25);
    const d2 = pharynxDefect(vol, f, resectionMask(inp, f, 'faringolaringectomia', 'direito', e), false);
    expect(d2.circumferential).toBe(true);
    expect(d2.options.join(' ')).toMatch(/ALT|jejuno/i);
    const labels = seg.labels.slice();
    const d = applyResection(labels, total);
    expect(d.indices.length).toBeGreaterThan(1000);
  });

  it('traqueostoma e prótese fonatória', () => {
    const st = stomaPlan(inp, f);
    expect(st.transverseMm).toBeGreaterThan(10);
    expect(st.teWallMm!).toBeGreaterThan(3);
    expect(st.teWallMm!).toBeLessThan(12);
    expect(st.prosthesisMm).toBeGreaterThanOrEqual(st.teWallMm! + 2);
    expect(st.teMethod).toMatch(/esófago/);
  });

  it('exposição transoral e trajeto da endoscopia', () => {
    const aw = airwayReport(vol, seg.labels, structs, names, 0);
    const ex = exposure(inp, f, { thyromentalMm: aw.thyromentalMm, hyomentalMm: aw.hyomentalMm, anteriorCommissure: e.anteriorCommissure });
    expect(ex.incisor).not.toBeNull();
    expect(ex.distanceMm).toBeGreaterThan(60);
    expect(ex.distanceMm).toBeLessThan(130);
    expect(['favorável', 'intermédia', 'difícil']).toContain(ex.rating);
    expect(ex.reasons.some((r) => /comissura anterior/.test(r))).toBe(true);
    const path = endoscopePath(f);
    expect(path.length).toBeGreaterThan(20);
    // desce: z decrescente
    expect(path[0][2]).toBeGreaterThan(path[path.length - 1][2]);
  });
});

describe('regras do T (TNM 8) em extensões sintéticas', () => {
  const base: TumorExtent = {
    voxels: 100, volumeCm3: 0.2, maxDiameterMm: 10, bySubsite: [{ subsite: 'glote', pct: 100 }], site: 'glote', zMin: 0, zMax: 5,
    crossesMidline: false, anteriorCommissure: false, posteriorCommissure: false, preEpiglotticMm: 0, paraglotticMm: 0, subglotticExtMm: 0, supraglotticExtMm: 0,
    thyroidCartMm: 10, cricoidMm: 10, hyoidMm: 20, thyroidGlandMm: 20, extralaryngealMm3: 0, esophagus: false, prevertebralMm: 20, carotids: [],
    toCricoidBottomMm: 20, toHyoidMm: 30, side: 'direito',
  };
  it('glote', () => {
    expect(stageT(base, clin).t).toBe('T1a');
    expect(stageT({ ...base, anteriorCommissure: true }, clin).t).toBe('T1b');
    expect(stageT({ ...base, bySubsite: [{ subsite: 'glote', pct: 80 }, { subsite: 'subglote', pct: 20 }] }, clin).t).toBe('T2');
    expect(stageT(base, { ...clin, mobility: 'reduzida' }).t).toBe('T2');
    expect(stageT({ ...base, paraglotticMm: 4 }, clin).t).toBe('T3');
    expect(stageT({ ...base, extralaryngealMm3: 400 }, clin).t).toBe('T4a');
    expect(stageT({ ...base, prevertebralMm: 0 }, clin).t).toBe('T4b');
    expect(stageT({ ...base, carotids: [{ name: 'Carótida', pct: 80 }] }, clin).t).toBe('T4b');
  });
  it('supraglote e subglote', () => {
    const sg = { ...base, site: 'supraglote' as const, bySubsite: [{ subsite: 'supraglote' as const, pct: 100 }] };
    expect(stageT(sg, clin).t).toBe('T1');
    expect(stageT({ ...sg, preEpiglotticMm: 5 }, clin).t).toBe('T3');
    const sub = { ...base, site: 'subglote' as const, bySubsite: [{ subsite: 'subglote' as const, pct: 100 }] };
    expect(stageT(sub, clin).t).toBe('T1');
    expect(stageT({ ...sub, cricoidMm: 0 }, clin).t).toBe('T4a');
  });
  it('hipofaringe', () => {
    const h = { ...base, site: 'hipofaringe' as const, bySubsite: [{ subsite: 'seio piriforme direito' as const, pct: 100 }] };
    expect(stageT(h, clin).t).toBe('T1');
    expect(stageT({ ...h, maxDiameterMm: 30 }, clin).t).toBe('T2');
    expect(stageT({ ...h, maxDiameterMm: 45 }, clin).t).toBe('T3');
    expect(stageT(h, { ...clin, mobility: 'fixa' }).t).toBe('T3');
    expect(stageT({ ...h, esophagus: true }, clin).t).toBe('T3');
    expect(stageT({ ...h, thyroidCartMm: 0 }, clin).t).toBe('T4a');
  });
});
