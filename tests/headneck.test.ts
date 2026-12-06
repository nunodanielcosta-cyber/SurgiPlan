import { describe, expect, it } from 'vitest';
import { makePhantomWithStructures, PHANTOM_STRUCTURES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { sphereVoxels } from '../src/core/hnCommon';
import { oralCavityAnalysis } from '../src/core/oralCavity';
import { clinicalN, stageGroup, tnmAgreement, tnmSuggestion } from '../src/core/tnm';
import { levelKeys, neckDissectionPlan } from '../src/core/neckPlan';
import { pittsburgh, skullBaseAnalysis } from '../src/core/lateralSkullBase';
import { faceZone, skinPlan, submandibularAnalysis } from '../src/core/skinGland';
import { pedicleGeometry, rankFreeFlaps } from '../src/core/freeFlapPlan';
import { loadOutcomes, outcomesCSV, outcomeStats, saveOutcomes, type OutcomeRecord } from '../src/core/outcomes';
import { airwayPlan, tubeOD } from '../src/core/airwayPlan';
import { evaluateChecklist } from '../src/core/checklist';
import type { DefectAnalysis } from '../src/core/reconstruction';
import type { TracheaInfo } from '../src/core/thyroid';
import type { Vec3 } from '../src/core/volume';

const { volume: vol, structs } = makePhantomWithStructures(1.2);
const seg = segment(vol, defaultSegParams(vol));
const names = new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name]));
const base = { vol, labels: seg.labels, structs, names, midX: 0 };
function withTumor(c: Vec3, r: number) {
  const s2 = structs.slice();
  for (let i = 0; i < s2.length; i++) if (s2[i] === 18) s2[i] = 0;
  for (const i of sphereVoxels(vol, c, r)) s2[i] = 18;
  return { ...base, structs: s2 };
}

describe('cavidade oral', () => {
  it('língua: DOI ≈ 7–8 mm → T2, sem osso', () => {
    const r = oralCavityAnalysis(withTumor([-8, -55, -27], 5));
    expect(r.subsite).toBe('língua (2/3 anteriores)');
    expect(r.side).toBe('direito');
    expect(r.doiMm!).toBeGreaterThan(5.5);
    expect(r.doiMm!).toBeLessThan(10);
    expect(r.exophyticMm).toBeGreaterThan(0.5);
    expect(r.t.t).toBe('T2');
    expect(r.mandible!.resection).toBe('nenhuma');
    expect(r.mandible!.distMm).toBeGreaterThan(8);
  });
  it('DOI indicada pela RM manda', () => {
    expect(oralCavityAnalysis(withTumor([-8, -55, -27], 5), { doiOverrideMm: 3 }).t.t).toBe('T1');
  });
  it('gengiva perto do osso → marginal; invasão medular → segmentar + T4a + fíbula', () => {
    const near = oralCavityAnalysis(withTumor([-23, -62, -32], 4));
    expect(near.mandible!.boneInvasionMm).toBe(0);
    expect(near.mandible!.distMm).toBeLessThan(10);
    expect(near.mandible!.resection).toBe('marginal');
    expect(oralCavityAnalysis(withTumor([-23, -62, -32], 4), { priorRT: true }).mandible!.resection).toBe('segmentar');
    const deep = oralCavityAnalysis(withTumor([-23, -66, -41], 6));
    expect(deep.mandible!.pattern).toBe('invasão medular');
    expect(deep.mandible!.resection).toBe('segmentar');
    expect(deep.t.t).toBe('T4a');
    expect(deep.mandible!.segmentMm!).toBeGreaterThan(40);
    expect(deep.mandible!.fibulaSegments).toBeGreaterThanOrEqual(1);
  });
  it('sem tumor oral → erro claro', () => {
    expect(() => oralCavityAnalysis(base)).toThrow(/cavidade oral/);
  });
});

describe('TNM 8', () => {
  it('N não-HPV', () => {
    expect(clinicalN('cavidade oral', [], 'dta.').n).toBe('N0');
    expect(clinicalN('cavidade oral', [{ longAxisMm: 25, side: 'dta.', level: 'II' }], 'dta.').n).toBe('N1');
    expect(clinicalN('cavidade oral', [{ longAxisMm: 45, side: 'dta.', level: 'II' }], 'dta.').n).toBe('N2a');
    expect(clinicalN('laringe', [{ longAxisMm: 20, side: 'dta.', level: 'II' }, { longAxisMm: 15, side: 'dta.', level: 'III' }], 'dta.').n).toBe('N2b');
    expect(clinicalN('laringe', [{ longAxisMm: 20, side: 'esq.', level: 'II' }], 'dta.').n).toBe('N2c');
    expect(clinicalN('hipofaringe', [{ longAxisMm: 70, side: 'dta.', level: 'II' }], 'dta.').n).toBe('N3a');
    expect(clinicalN('hipofaringe', [{ longAxisMm: 20, side: 'dta.', level: 'II', ene: true }], 'dta.').n).toBe('N3b');
  });
  it('N p16+, tiroide e nasofaringe', () => {
    expect(clinicalN('orofaringe p16+', [{ longAxisMm: 50, side: 'dta.', level: 'II' }, { longAxisMm: 20, side: 'dta.', level: 'III' }], 'dta.').n).toBe('N1');
    expect(clinicalN('orofaringe p16+', [{ longAxisMm: 20, side: 'esq.', level: 'II' }], 'dta.').n).toBe('N2');
    expect(clinicalN('tiroide (diferenciado)', [{ longAxisMm: 9, side: 'dta.', level: 'VI' }], 'dta.').n).toBe('N1a');
    expect(clinicalN('tiroide (diferenciado)', [{ longAxisMm: 9, side: 'dta.', level: 'III' }], 'dta.').n).toBe('N1b');
    expect(clinicalN('nasofaringe', [{ longAxisMm: 20, side: 'dta.', level: 'IV' }], 'dta.').n).toBe('N3');
  });
  it('estádios', () => {
    expect(stageGroup('cavidade oral', 'T2', 'N0')).toBe('II');
    expect(stageGroup('cavidade oral', 'T1', 'N1')).toBe('III');
    expect(stageGroup('cavidade oral', 'T4a', 'N0')).toBe('IVA');
    expect(stageGroup('laringe', 'T2', 'N3b')).toBe('IVB');
    expect(stageGroup('laringe', 'T2', 'N0', 'M1')).toBe('IVC');
    expect(stageGroup('orofaringe p16+', 'T2', 'N1')).toBe('I');
    expect(stageGroup('orofaringe p16+', 'T3', 'N1')).toBe('II');
    expect(stageGroup('orofaringe p16+', 'T4', 'N0')).toBe('III');
    expect(stageGroup('tiroide (diferenciado)', 'T3', 'N1b', 'M0', { age: 40 })).toBe('I');
    expect(stageGroup('tiroide (diferenciado)', 'T3', 'N1b', 'M0', { age: 70 })).toBe('II');
    const s = tnmSuggestion('cavidade oral', 'T2', [{ longAxisMm: 25, side: 'dta.', level: 'II' }], 'dta.');
    expect(s.stage).toBe('III');
    const ag = tnmAgreement([{ suggested: { t: 'T2', n: 'N1', stage: 'III' }, actual: { t: 'pT2', n: 'pN2b', stage: 'IVA' } }, { suggested: { t: 'T1', n: 'N0', stage: 'I' }, actual: { t: 'pT1', n: 'pN0' } }]);
    expect(ag.t).toBe(100);
    expect(ag.N).toBe(50);
    expect(ag.stage).toBe(0);
  });
});

describe('esvaziamento cervical por subsítio', () => {
  it('língua cN0 com DOI > 4: I–IV ipsilateral, nada contralateral', () => {
    const p = neckDissectionPlan({ site: 'cavidade oral', subsite: 'língua (2/3 anteriores)', t: 'T2', nodes: [], tumorSide: 'dta.', crossesMidline: false, doiMm: 7 });
    const d = p.sides.find((s) => s.side === 'dta.')!;
    expect(d.levels).toEqual(['Ia', 'Ib', 'IIa', 'IIb', 'III', 'IV']);
    expect(d.dissection).toBe('seletivo');
    expect(d.preserve.join()).toMatch(/acessório.*jugular.*Esterno/);
    expect(d.preserve.join()).toMatch(/marginal mandibular/);
    expect(p.sides.find((s) => s.side === 'esq.')!.levels).toEqual([]);
    expect(d.risk.Ib).toBeGreaterThan(d.risk.IV!);
  });
  it('cN+ com XI invadido: sacrifício e radical modificado; orofaringe bilateral', () => {
    const p = neckDissectionPlan({ site: 'orofaringe p16−', subsite: 'base da língua', t: 'T2', nodes: [{ side: 'esq.', level: 'IIa', longAxisMm: 35, invades: ['XI'] }], tumorSide: 'esq.', crossesMidline: false });
    const e = p.sides.find((s) => s.side === 'esq.')!;
    expect(e.dissection).toBe('radical modificado');
    expect(e.sacrifice.join()).toMatch(/acessório/);
    expect(e.levels).toContain('IV');
    expect(p.sides.find((s) => s.side === 'dta.')!.levels).toEqual(['IIa', 'IIb', 'III', 'IV']);
  });
  it('tiroide N1a → central; chaves 3D', () => {
    const p = neckDissectionPlan({ site: 'tiroide (diferenciado)', t: 'T2', nodes: [{ side: 'dta.', level: 'VI', longAxisMm: 9 }], tumorSide: 'dta.', crossesMidline: false });
    const d = p.sides.find((s) => s.side === 'dta.')!;
    expect(d.dissection).toBe('central');
    expect(d.preserve.join()).toMatch(/recorrente/);
    expect(levelKeys([{ ...d, levels: ['Ia', 'IIa', 'III', 'VI'] }], ['IA', 'IIA dta.', 'IIB dta.', 'IIA esq.', 'III dta.', 'IV dta.', 'VI'])).toEqual(['IA', 'IIA dta.', 'III dta.', 'VI']);
  });
});

describe('base do crânio e osso temporal', () => {
  it('compartimentos e abordagens', () => {
    const np = skullBaseAnalysis(withTumor([0, -8, -2], 5));
    expect(np.compartment).toBe('nasofaringe');
    expect(np.approaches[0].name).toMatch(/endonasal/i);
    expect(np.landmarks.some((l) => /oval/.test(l.name) && l.estimated)).toBe(true);
    const pre = skullBaseAnalysis(withTumor([-18, -20, -25], 6));
    expect(pre.compartment).toBe('parafaríngeo pré-estiloide');
    expect(pre.side).toBe('direito');
    expect(pre.approaches.find((a) => a.fit === 'preferida')!.name).toMatch(/Transcervical/);
    const post = skullBaseAnalysis(withTumor([-22, 4, -25], 5));
    expect(post.compartment).toBe('parafaríngeo pós-estiloide');
    expect(post.carotidDisplaced).toBe('anterior');
    expect(post.distances[0].mm!).toBeLessThan(4);
    expect(skullBaseAnalysis(withTumor([-38, -35, -10], 6)).compartment).toBe('fossa infratemporal');
  });
  it('dois tumores (língua + parafaríngeo): cada módulo escolhe o seu', () => {
    const inp = withTumor([-8, -55, -27], 5);
    const s2 = inp.structs.slice();
    for (const i of sphereVoxels(vol, [-22, 4, -25], 5)) s2[i] = 21;
    const both = { ...inp, structs: s2, names: new Map([...names, [21, 'Tumor parafaríngeo']]) };
    const sb = skullBaseAnalysis(both);
    expect(sb.compartment).toBe('parafaríngeo pós-estiloide');
    expect(sb.maxMm).toBeLessThan(15);
    const oc = oralCavityAnalysis(both);
    expect(oc.maxMm).toBeLessThan(15);
    expect(oc.subsite).toBe('língua (2/3 anteriores)');
  });
  it('Pittsburgh', () => {
    const f = { boneErosion: 'nenhuma' as const, softTissueMm: 0, middleEar: false, mastoid: false, medialWall: false, cochlea: false, petrousApex: false, carotidCanal: false, jugularForamen: false, dura: false, tmj: false, parotid: false, facialParesis: false, nodes: false };
    expect(pittsburgh(f).t).toBe('T1');
    expect(pittsburgh(f).resection).toMatch(/LTBR/);
    expect(pittsburgh({ ...f, boneErosion: 'parcial' }).t).toBe('T2');
    expect(pittsburgh({ ...f, middleEar: true }).t).toBe('T3');
    const t4 = pittsburgh({ ...f, facialParesis: true, nodes: true });
    expect(t4.t).toBe('T4');
    expect(t4.stage).toBe('IV');
    expect(t4.facialNerve).toMatch(/enxerto/);
    expect(pittsburgh({ ...f, carotidCanal: true }).resection).toMatch(/TTBR/);
  });
});

describe('pele e glândula submandibular', () => {
  const ref = { midX: 0, eyeZ: 22, mouthZ: -22, earY: -4 };
  it('zonas e margens', () => {
    expect(faceZone([-5, -95, 10], ref)).toMatch(/nariz/);
    expect(faceZone([0, -40, 90], ref)).toMatch(/couro cabeludo anterior/);
    const bcc = skinPlan({ histology: 'CBC', diameterMm: 8 }, 'nariz (ponta/asa)');
    expect(bcc.hZone).toBe(true);
    expect(bcc.risk).toBe('alto');
    expect(bcc.technique).toMatch(/Mohs/);
    expect(skinPlan({ histology: 'CBC', diameterMm: 8 }, 'pescoço').marginMm).toEqual([4, 4]);
    const mel = skinPlan({ histology: 'melanoma', diameterMm: 12, breslowMm: 1.5 }, 'malar / bochecha');
    expect(mel.marginMm).toEqual([10, 20]);
    expect(mel.t).toBe('T2a');
    expect(mel.sentinel.indicated).toBe(true);
    expect(mel.sentinel.basins.join()).toMatch(/Parótida/);
    expect(mel.defectMm).toBe(32);
    expect(skinPlan({ histology: 'melanoma', diameterMm: 6, breslowMm: 0.5 }, 'pescoço').sentinel.indicated).toBe(false);
  });
  it('submandibular confinada → sialadenectomia; marginal em risco', () => {
    const r = submandibularAnalysis(withTumor([-34, -42, -62], 5));
    expect(r.side).toBe('direita');
    expect(r.confined).toBe(true);
    expect(r.operation).toMatch(/sialadenectomia/);
    expect(r.nerves[0].name).toMatch(/marginal/);
    expect(submandibularAnalysis(withTumor([-34, -42, -62], 5), { malignant: true }).operation).toMatch(/nível I/);
  });
});

describe('retalhos livres e pedículo', () => {
  const defect = (o: Partial<DefectAnalysis>): DefectAnalysis => ({ volumeCm3: 30, centroid: [0, 0, 0], skinAreaCm2: 0, skinLengthMm: 0, skinWidthMm: 0, mucosaAreaCm2: 20, boneVolumeCm3: 0, boneLengthMm: 0, throughAndThrough: false, side: 'dta.', voxels: new Int32Array(), ...o });
  const vessels = [{ id: 1, name: 'Artéria facial', kind: 'artéria' as const, distMm: 50 }, { id: 2, name: 'Veia jugular interna', kind: 'veia' as const, distMm: 60 }];
  it('defeito ósseo → fíbula primeiro; doença arterial → escápula', () => {
    const r = rankFreeFlaps(defect({ volumeCm3: 40, boneVolumeCm3: 15, boneLengthMm: 80 }), vessels);
    expect(r[0].flap.key).toBe('fibula');
    expect(r[0].pedicleNeedMm).toBe(80);
    expect(r[0].issues.join()).toMatch(/Pedículo 60 mm < 80/);
    const p = rankFreeFlaps(defect({ volumeCm3: 40, boneVolumeCm3: 15, boneLengthMm: 80 }), vessels, { peripheralVascularDisease: true });
    expect(p[0].flap.key).toBe('scapula');
  });
  it('língua parcial → antebraço/MSAP; glossectomia total → ALT', () => {
    const small = rankFreeFlaps(defect({ volumeCm3: 20 }), vessels);
    expect(['rfff', 'msap']).toContain(small[0].flap.key);
    const big = rankFreeFlaps(defect({ volumeCm3: 150, mucosaAreaCm2: 60 }), vessels);
    expect(big[0].flap.key).toBe('alt');
  });
  it('geometria do pedículo', () => {
    const g = pedicleGeometry([0, 0, 0], [30, 40, 0], 120);
    expect(g.straightMm).toBe(50);
    expect(g.pathMm).toBe(60);
    expect(g.ok).toBe(true);
  });
});

describe('registo de resultados', () => {
  const mem = new Map<string, string>();
  const st = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  const rec = (o: Partial<OutcomeRecord>): OutcomeRecord => ({ id: Math.random().toString(36), date: '2026-12-01', region: 'tiroide', code: 'X', values: {}, suggested: { t: 'T1', n: 'N0', stage: 'I' }, actual: {}, ...o });
  it('estatísticas e CSV', () => {
    const rows = [
      rec({ values: { rln: 'transitória', hypoca: 'não', margin: 'livres (≥ 5 mm)' } }),
      rec({ values: { rln: 'não', hypoca: 'definitiva (> 6 meses)' } }),
      rec({ region: 'parótida', values: { hb: 'III', hb12: 'I', margin: 'positivas' } }),
      rec({ region: 'orofaringe', values: { bleed: 'major (bloco/embolização)' }, suggested: { t: 'T2', n: 'N1', stage: 'I', plan: 'TORS possível' }, actual: { t: 'pT2', n: 'pN1', plan: 'TORS possível' } }),
    ];
    saveOutcomes(rows, st);
    const back = loadOutcomes(st);
    expect(back).toHaveLength(4);
    const s = outcomeStats(back);
    expect(s.rln.transient).toBe(50);
    expect(s.hypoca.permanent).toBe(50);
    expect(s.facial.immediateGood).toBe(0);
    expect(s.facial.hb12Good).toBe(100);
    expect(s.torsBleed.major).toBe(100);
    expect(s.margins.positive).toBe(50);
    expect(s.tnm.t).toBe(100);
    expect(s.planMatch.pct).toBe(100);
    expect(s.lines.join('\n')).toMatch(/Paralisia recorrente/);
    expect(outcomesCSV(back).split('\n')[0]).toMatch(/região;código/);
  });
});

describe('plano de via aérea', () => {
  const tr = (o: Partial<TracheaInfo>): TracheaInfo => ({ maxDeviationMm: 2, deviationSide: '—', deviationZ: 0, refAreaMm2: 250, minAreaMm2: 240, minAreaZ: -130, narrowingPct: 5, minTransverseMm: 17, minApMm: 15, stenosisLengthMm: 0, pattern: '', slices: [], ...o });
  it('traqueia normal → tubo 7–8, convencional', () => {
    const p = airwayPlan({ region: 'tiroide', trachea: tr({}) });
    expect(p.tube!.idMm).toBeGreaterThanOrEqual(7);
    expect(p.difficulty).toBe('baixo');
    expect(p.intubation).toBe('convencional');
  });
  it('compressão grave → tubo pequeno, fibroscopia acordado, traqueomalácia', () => {
    const p = airwayPlan({ region: 'tiroide', trachea: tr({ narrowingPct: 60, minTransverseMm: 8, minApMm: 14, stenosisLengthMm: 40, maxDeviationMm: 14, deviationSide: 'esquerda' }), retrosternal: { present: true, posteriorMediastinum: false, belowArch: true } });
    expect(p.tube!.idMm).toBeLessThanOrEqual(5);
    expect(tubeOD(p.tube!.idMm)).toBeLessThanOrEqual(7.7);
    expect(p.difficulty).toBe('alto');
    expect(p.intubation).toBe('fibroscopia acordado');
    expect(p.tracheostomy.recommended).toBe('considerar');
    const items = evaluateChecklist({ exam: 'dicom', segmented: true, steps: 0, criticalDefined: [], criticalHit: [], tumor: false, marginMm: null, boneRemovedCm3: 0, reconstruction: [], implants: { total: 0, warn: 0 }, airwayAnalysed: true, savedToFile: false, reportOpened: false, airwayRisk: { difficulty: p.difficulty, intubation: p.intubation, tracheostomy: p.tracheostomy.recommended, reasons: p.reasons } }, {});
    expect(items.find((i) => i.id === 'difficult-airway')!.status).toBe('warn');
  });
  it('TORS: base da língua bilateral → traqueotomia; amígdala → não', () => {
    expect(airwayPlan({ region: 'orofaringe', oro: { tumorMl: 14, baseOfTongue: true, bilateral: true } }).tracheostomy.recommended).toBe('sim');
    expect(airwayPlan({ region: 'orofaringe', oro: { tumorMl: 3, baseOfTongue: false, bilateral: false } }).tracheostomy.recommended).toBe('não');
    expect(airwayPlan({ region: 'cavidade oral', oral: { segmental: true, freeFlap: true, bilateralNeck: false, floorOfMouthAnterior: false } }).tracheostomy.recommended).toBe('sim');
  });
});
