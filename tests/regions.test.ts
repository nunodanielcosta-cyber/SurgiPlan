import { describe, expect, it } from 'vitest';
import { makePhantomWithStructures, PHANTOM_STRUCTURES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { LABEL_AIR, LABEL_SOFT } from '../src/core/labels';
import { indexOf, posOf, sphereVoxels } from '../src/core/hnCommon';
import { thyroidAnalysis } from '../src/core/thyroid';
import { parotidAnalysis, planeSheetVoxels } from '../src/core/parotid';
import { oropharynxAnalysis } from '../src/core/oropharynx';
import { sinonasalAnalysis } from '../src/core/sinonasal';
import { compareVoxelSets, parseLabelNames, suggestMapping, validationCSV, validationSummary } from '../src/core/validation';
import { operativeBed, removedFromDiffs } from '../src/core/rtBed';
import { larynxPlannedVsActual } from '../src/core/larynxPostop';
import { applyResection, larynxFrame, resectionMask, sliceAt, stomaPlan } from '../src/core/larynx';
import type { Vec3 } from '../src/core/volume';

const { volume: vol, structs } = makePhantomWithStructures(1.2);
const seg = segment(vol, defaultSegParams(vol));
const names = new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name]));
const base = { vol, labels: seg.labels, structs, names, midX: 0 };
const TUMOR = 18;
/** estruturas com um "tumor" esférico noutro sítio (o tumor laríngeo do fantoma sai) */
function withTumor(c: Vec3, r: number) {
  const s2 = structs.slice();
  for (let i = 0; i < s2.length; i++) if (s2[i] === TUMOR) s2[i] = 0;
  for (const i of sphereVoxels(vol, c, r)) s2[i] = TUMOR;
  return { ...base, structs: s2 };
}

describe('tiroide e paratiroides', () => {
  const r = thyroidAnalysis(base);
  it('lobos, istmo e traqueia centrada', () => {
    const [d, e, ist] = r.lobes;
    expect(d.volumeMl).toBeGreaterThan(4);
    expect(Math.abs(d.volumeMl - e.volumeMl)).toBeLessThan(0.6);
    expect(ist.volumeMl).toBeGreaterThan(0.1);
    expect(d.ccMm).toBeGreaterThan(38);
    expect(r.trachea).toBeTruthy();
    expect(Math.abs(r.trachea!.maxDeviationMm)).toBeLessThan(2);
    expect(r.trachea!.narrowingPct).toBeLessThan(20);
    expect(r.retro.present).toBe(false);
    expect(r.approach.approach).toBe('cervical');
  });
  it('nervos recorrentes no sulco traqueoesofágico e paratiroides', () => {
    expect(r.nerves).toHaveLength(2);
    for (const n of r.nerves) {
      const lat = n.side === 'dta' ? -1 : 1;
      for (const p of n.points) {
        expect(lat * p[0]).toBeGreaterThan(5); // lado certo
        expect(p[1]).toBeGreaterThan(-24); // atrás da parede posterior da traqueia (y ≈ −18)
      }
      expect(n.glandMm).not.toBeNull();
    }
    // à direita o nervo é mais lateral em baixo (trajeto oblíquo)
    const dta = r.nerves.find((n) => n.side === 'dta')!;
    expect(dta.points[0][0]).toBeLessThan(dta.points[dta.points.length - 2][0] - 3);
    expect(r.parathyroids.map((p) => p.name).join()).toMatch(/superior dta.*inferior dta.*superior esq.*inferior esq/);
    const sup = r.parathyroids.find((p) => /superior dta/.test(p.name))!;
    const inf = r.parathyroids.find((p) => /inferior dta/.test(p.name))!;
    expect(sup.center[2]).toBeGreaterThan(inf.center[2] + 10);
  });
  it('compartimento central entre as carótidas, do hioide para baixo', () => {
    expect(r.centralMl).toBeGreaterThan(5);
    expect(r.centralBounds.top).toBe('osso hioide');
    for (const id of r.centralVoxels.slice(0, 5000)) {
      const p = posOf(vol, id);
      expect(Math.abs(p[0])).toBeLessThan(24);
      expect(p[2]).toBeLessThanOrEqual(-77);
    }
    // o gânglio paratraqueal do fantoma (nível VI) fica dentro do compartimento
    const node = indexOf(vol, [-12, -18, -156]);
    expect(new Set(r.centralVoxels).has(node)).toBe(true);
  });
  it('extensão retroesternal, desvio e compressão da traqueia', () => {
    const s2 = structs.slice();
    const nm = new Map(names);
    nm.set(21, 'Manúbrio do esterno');
    for (let i = 0; i < s2.length; i++) {
      const p = posOf(vol, i);
      if (!s2[i] && Math.abs(p[0]) < 20 && p[1] > -56 && p[1] < -48 && p[2] < -140) s2[i] = 21;
    }
    // estreita a traqueia pela esquerda entre −150 e −140
    const lab = seg.labels.slice();
    for (let i = 0; i < lab.length; i++) {
      if (lab[i] !== LABEL_AIR) continue;
      const p = posOf(vol, i);
      if (p[2] > -150 && p[2] < -140 && p[0] > -1 && p[1] < -15 && p[1] > -36) lab[i] = LABEL_SOFT;
    }
    const r2 = thyroidAnalysis({ ...base, labels: lab, structs: s2, names: nm, midX: -6 });
    expect(Math.abs(r2.retro.inletZ! + 140)).toBeLessThan(1.5);
    expect(r2.retro.present).toBe(true);
    expect(r2.retro.depthBelowMm).toBeGreaterThan(6);
    expect(r2.retro.depthBelowMm).toBeLessThan(14);
    expect(r2.approach.approach).toBe('cervical');
    expect(r2.trachea!.deviationSide).toBe('esquerda');
    expect(r2.trachea!.narrowingPct).toBeGreaterThan(35);
    expect(r2.trachea!.minAreaZ).toBeLessThan(-139);
  });
  it('sem glândula: erro claro', () => {
    expect(() => thyroidAnalysis({ ...base, names: new Map([...names].filter(([id]) => id !== 7)) })).toThrow(/tiroide/);
  });
});

describe('parótida', () => {
  it('tumor superficial → parotidectomia superficial', () => {
    const r = parotidAnalysis(withTumor([62, -2, -20], 4));
    expect(r.side).toBe('esquerda');
    expect(r.rmvSource).toBe('estimada (atrás do ramo)');
    expect(r.superficialMl).toBeGreaterThan(2);
    expect(r.deepMl).toBeGreaterThan(2);
    expect(r.tumor!.location).toBe('lobo superficial');
    expect(r.tumor!.deepPct).toBe(0);
    expect(r.surgery).toMatch(/superficial/);
    expect(planeSheetVoxels(vol, r).length).toBeGreaterThan(100);
  });
  it('lobo profundo → total; medial ao ramo → parafaríngeo', () => {
    const deep = parotidAnalysis(withTumor([47, 2, -20], 4));
    expect(deep.tumor!.location).toBe('lobo profundo');
    expect(deep.surgery).toMatch(/total/);
    expect(deep.nerveRisk).toBe('alto');
    const pp = parotidAnalysis(withTumor([40, -16, -30], 4));
    expect(pp.tumor!.location).toBe('parafaríngeo');
    expect(pp.tumor!.parapharyngealPct).toBeGreaterThan(10);
  });
  it('lado direito pedido explicitamente', () => {
    const r = parotidAnalysis(base, 'direita');
    expect(r.side).toBe('direita');
    expect(r.tumor).toBeNull(); // o tumor laríngeo não conta como parotídeo
  });
});

describe('orofaringe (TORS)', () => {
  it('amígdala direita: carótida a ~7 mm, ligadura profilática', () => {
    const r = oropharynxAnalysis(withTumor([-12, -14, -45], 5));
    expect(r.main).toBe('amígdala/parede lateral direita');
    expect(r.side).toBe('direito');
    const ica = r.ica.find((c) => c.side === 'dta')!;
    expect(ica.tumorMm).toBeGreaterThan(4);
    expect(ica.tumorMm).toBeLessThan(10);
    expect(ica.retropharyngeal).toBe(false);
    expect(r.bleeding.risk).toBe('moderado');
    expect(r.ligation).toMatch(/Ligadura transcervical profilática dos ramos/);
    expect(r.verdict).toBe('TORS a confirmar'); // falta a exposição
    expect(oropharynxAnalysis(withTumor([-12, -14, -45], 5), { exposureDifficult: false }).verdict).toBe('TORS possível');
  });
  it('base da língua: artéria lingual estimada; carótida encostada → não indicada', () => {
    const bot = oropharynxAnalysis(withTumor([0, -32, -62], 5));
    expect(bot.main).toBe('base da língua');
    expect(bot.side).toBe('bilateral');
    expect(bot.lingual).toHaveLength(2);
    expect(Math.min(...bot.lingual.map((l) => l.tumorMm!))).toBeLessThan(20);
    const enc = oropharynxAnalysis(withTumor([-18, -6, -50], 5));
    expect(enc.verdict).toBe('TORS não indicada');
    expect(enc.bleeding.risk).toBe('alto');
    expect(enc.criteria.find((c) => /> 5 mm/.test(c.text))!.ok).toBe(false);
  });
});

describe('seios perinasais e base do crânio', () => {
  it('deteta os globos e classifica a fossa nasal', () => {
    const r = sinonasalAnalysis(withTumor([0, -80, 4], 5));
    expect(r.globes).toHaveLength(2);
    for (const g of r.globes) {
      expect(Math.abs(Math.abs(g.center[0]) - 31)).toBeLessThan(4);
      expect(Math.abs(g.center[2] - 22)).toBeLessThan(4);
    }
    expect(r.main).toBe('fossa nasal/septo');
    expect(r.orbit.every((o) => o.contactMm! > 8)).toBe(true);
    expect(r.corridors.map((c) => c.name)).toContain('Transnasal transetmoidal');
    expect(r.opticNerve.every((n) => n.source === 'estimado' && n.tumorMm! > 20)).toBe(true);
  });
  it('etmoide com invasão da órbita e da base do crânio', () => {
    const r = sinonasalAnalysis(withTumor([-14, -70, 20], 5));
    const dta = r.orbit.find((o) => o.side === 'dta')!;
    expect(dta.fatPct).toBeGreaterThan(10);
    expect(dta.grade).toMatch(/globo|gordura/);
    expect(r.orbit.find((o) => o.side === 'esq')!.grade).toBe('sem relação com a órbita');
    expect(r.skullBase.contactMm).toBeLessThan(2);
    expect(r.corridors.find((c) => c.name === 'Órbita')!.feasible).toBe('com limites');
    expect(r.openApproach.length).toBeGreaterThan(0);
  });
  it('seio maxilar', () => {
    const r = sinonasalAnalysis(withTumor([-21, -60, -2], 6));
    expect(r.main).toBe('seio maxilar');
    expect(r.corridors[0].name).toMatch(/Maxilectomia medial/);
  });
});

describe('validação com contornos de referência', () => {
  const cric = [...structs.keys()].filter((i) => structs[i] === 15);
  it('Dice/HD95 de máscaras iguais e deslocadas', () => {
    const same = compareVoxelSets(vol, cric, cric);
    expect(same.dice).toBe(1);
    expect(same.hd95Mm).toBe(0);
    const [nx] = vol.dims;
    const shifted = cric.map((i) => i + 2 * nx); // 2,4 mm em y
    const m = compareVoxelSets(vol, cric, shifted);
    expect(m.dice).toBeLessThan(0.9);
    expect(m.dice).toBeGreaterThan(0.3);
    expect(m.centroidMm).toBeCloseTo(2.4, 1);
    expect(m.hd95Mm).toBeGreaterThan(1);
    expect(m.hd95Mm).toBeLessThan(4);
  });
  it('nomes das etiquetas e emparelhamento', () => {
    const itk = parseLabelNames('# ITK-SNAP\n0 0 0 0 0 0 0 "Clear Label"\n1 255 0 0 1 1 1 "cricoid"\n2 0 255 0 1 1 1 "thyroid_cartilage"\n3 0 0 255 1 1 1 "GTV"');
    expect([...itk.values()]).toEqual(['cricoid', 'thyroid_cartilage', 'GTV']);
    expect(parseLabelNames('{"1":"hyoid","2":{"name":"mandible"}}').get(2)).toBe('mandible');
    expect(parseLabelNames('1;Parótida esq.\n2;Parótida dta.').get(1)).toBe('Parótida esq.');
    const map = suggestMapping(itk, names);
    expect(map.get(1)).toBe(15);
    expect(map.get(2)).toBe(17);
    expect(map.get(3)).toBe(18);
    const cases = [{ date: '2026-01-01', rows: [{ structure: 'Cartilagem cricoide', refLabel: 1, ...compareVoxelSets(vol, cric, cric) }] }];
    expect(validationSummary(cases)[0].diceMean).toBe(1);
    expect(validationCSV(cases).split('\n')).toHaveLength(2);
  });
});

describe('leito operatório para RT', () => {
  const tumor = [...structs.keys()].filter((i) => structs[i] === TUMOR);
  it('ressecção com margem: leito, zonas de margem próxima, sem positiva', () => {
    const lab = seg.labels.slice();
    const mask = new Uint8Array(lab.length);
    for (const i of sphereVoxels(vol, [-5, -24, -100], 11.5)) mask[i] = 1;
    const d = applyResection(lab, mask);
    const removed = removedFromDiffs([d]);
    const r = operativeBed(vol, lab, removed, tumor);
    expect(r.tumorRemovedPct).toBe(100);
    expect(r.minMarginMm).toBeGreaterThan(2);
    expect(r.minMarginMm).toBeLessThan(5);
    expect(r.highRiskVoxels.length).toBeGreaterThan(0);
    expect(r.positiveVoxels.length).toBe(0);
    expect(r.bedVoxels.length).toBeGreaterThan(removed.length);
    // anel de 10 mm à volta de uma esfera de 11,5 mm: < (21,5/11,5)³ ≈ 6,5× o volume removido
    expect(r.bedVoxels.length).toBeLessThan(removed.length * 7);
    expect(r.advice.join(' ')).toMatch(/RTSTRUCT/);
  });
  it('peça curta: tumor residual e margem positiva', () => {
    const lab = seg.labels.slice();
    const mask = new Uint8Array(lab.length);
    for (const i of sphereVoxels(vol, [-5, -24, -100], 7)) mask[i] = 1;
    const removed = removedFromDiffs([applyResection(lab, mask)]);
    const r = operativeBed(vol, lab, removed, tumor);
    expect(r.residualMl).toBeGreaterThan(0);
    expect(r.positiveVoxels.length).toBeGreaterThan(0);
    expect(r.advice.join(' ')).toMatch(/fora da peça/);
  });
  it('sem ressecção: erro', () => {
    expect(() => operativeBed(vol, seg.labels, [], tumor)).toThrow(/aplique/);
  });
});

describe('laringe: planeado vs real', () => {
  const f = larynxFrame(base)!;
  const mask = resectionMask(base, f, 'total', 'direito');
  const st = stomaPlan(base, f);
  const s = sliceAt(f, st.z);
  const punct: Vec3 = [0, s.yPost, st.z];
  const cart = new Uint8Array(structs.length);
  for (let i = 0; i < structs.length; i++) if (structs[i] === 15 || structs[i] === 17 || structs[i] === 14) cart[i] = 1;
  it('peça conforme e prótese encontrada perto da punção', () => {
    const post = vol.data.slice();
    for (let i = 0; i < mask.length; i++) if (mask[i]) post[i] = 40;
    // prótese de 8 mm ao longo de y, centrada na parede TE
    for (let i = 0; i < post.length; i++) {
      const p = posOf(vol, i);
      if (Math.hypot(p[0] - punct[0], p[2] - punct[2]) <= 2.6 && p[1] >= punct[1] - 0.5 && p[1] <= punct[1] + 7.5) post[i] = 900;
    }
    const r = larynxPlannedVsActual({ grid: vol, pre: vol.data, post, planned: mask, cartilage: cart, puncture: punct, prosthesisPlannedMm: 8 });
    expect(r.plannedCartMl).toBeGreaterThan(1);
    expect(r.removedAsPlannedPct).toBeGreaterThanOrEqual(95);
    expect(r.prosthesis).toBeTruthy();
    expect(r.prosthesis!.offsetMm).toBeLessThan(1.5);
    expect(Math.abs(r.prosthesis!.lengthMm - 8)).toBeLessThan(1.6);
    expect(r.prosthesis!.nearestSize).toBe(8);
    expect(r.verdict.join(' ')).toMatch(/conforme/);
  });
  it('cartilagem deixada para trás e sem prótese', () => {
    const r = larynxPlannedVsActual({ grid: vol, pre: vol.data, post: vol.data, planned: mask, cartilage: cart, puncture: punct });
    expect(r.removedAsPlannedPct).toBe(0);
    expect(r.prosthesis).toBeNull();
    expect(r.verdict.join(' ')).toMatch(/não encontrada/);
  });
});
