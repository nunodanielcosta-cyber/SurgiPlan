import { describe, expect, it } from 'vitest';
import { makePhantomWithStructures, PHANTOM_STRUCTURES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { LABEL_BONE, LABEL_SOFT } from '../src/core/labels';
import { posOf, sphereVoxels, voxelsOf } from '../src/core/hnCommon';
import { salvageAnalysis } from '../src/core/salvage';
import { brownReconstruction, maxillectomyFromDiffs, orbitDecision } from '../src/core/maxillectomy';
import { fibulaImplants } from '../src/core/fibulaImplants';
import { neckPlannedVsActual, parseNodesByLevel } from '../src/core/neckPostop';
import { adjuvantCTV } from '../src/core/rtAdjuvant';
import { compareExams, followUpSchedule } from '../src/core/followUp';
import { decryptBundle, encryptBundle, mergeBundles, type RegistryBundle } from '../src/core/registryCrypto';
import { rankFreeFlaps, rankRecipients } from '../src/core/freeFlapPlan';
import { outcomeStats, type OutcomeRecord } from '../src/core/outcomes';
import { neckLevels } from '../src/core/oncology';
import type { Diff } from '../src/core/edits';
import type { DefectAnalysis } from '../src/core/reconstruction';
import type { Vec3 } from '../src/core/volume';

const { volume: vol, structs } = makePhantomWithStructures(1.2);
const seg = segment(vol, defaultSegParams(vol));
const names = new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name]));
const base = { vol, labels: seg.labels, structs, names, midX: 0 };
function withTumor(c: Vec3, r: number) {
  const s2 = structs.slice();
  for (let i = 0; i < s2.length; i++) if (s2[i] === 18) s2[i] = 0;
  for (const i of sphereVoxels(vol, c, r)) if (s2[i] !== 2) s2[i] = 18;
  return { ...base, structs: s2 };
}
/** remove (rótulo → tecido mole) o osso dentro de uma caixa */
function boneDiff(box: [number, number][]): Diff {
  const idx: number[] = [];
  for (let i = 0; i < seg.labels.length; i++) {
    if (seg.labels[i] !== LABEL_BONE) continue;
    const p = posOf(vol, i);
    if (p.every((v, a) => v >= box[a][0] && v <= box[a][1])) idx.push(i);
  }
  return { indices: Int32Array.from(idx), before: new Uint8Array(idx.length).fill(LABEL_BONE), after: new Uint8Array(idx.length).fill(0) };
}

describe('resgate / recidiva', () => {
  it('carótida encarcerada → irressecável, teste de oclusão', () => {
    // carótida dta. em (-25, -7, z): tumor à volta
    const r = salvageAnalysis(withTumor([-25, -7, -100], 11));
    const c = r.carotid.find((x) => x.side === 'dta')!;
    expect(c.maxDeg).toBeGreaterThanOrEqual(270);
    expect(c.grade).toMatch(/encarceramento/);
    expect(r.occlusionTest).toBe(true);
    expect(r.resectable).not.toBe('provável');
  });
  it('tumor ao lado da carótida → contacto parcial; longe da coluna', () => {
    const r = salvageAnalysis(withTumor([-25, -16.5, -100], 6));
    const c = r.carotid.find((x) => x.side === 'dta')!;
    expect(c.maxDeg).toBeGreaterThan(0);
    expect(c.maxDeg).toBeLessThan(180);
    expect(r.prevertebral.status).toBe('livre');
  });
  it('tumor pré-vertebral → contacto com a coluna', () => {
    const r = salvageAnalysis(withTumor([0, 14, -100], 6));
    expect(r.prevertebral.status).toMatch(/contacto/);
    expect(r.resectable).toBe('improvável');
  });
  it('crescimento face ao volume anterior', () => {
    const r = salvageAnalysis(withTumor([-25, -20, -100], 6), { previousMl: 0.4, intervalDays: 60 });
    expect(r.growth!.pct).toBeGreaterThan(50);
    expect(r.growth!.doublingDays).toBeGreaterThan(0);
  });
});

describe('maxilectomia (Brown) e órbita', () => {
  it('maxilectomia baixa direita → II b; com pavimento → III', () => {
    const low = maxillectomyFromDiffs(base, [boneDiff([[-40, -2], [-95, -35], [-30, -8]])]);
    expect(low.vertical).toBe('II');
    expect(low.horizontal).toBe('b');
    expect(low.palateSides.dta).toBeGreaterThan(low.palateSides.esq);
    expect(low.reconstruction.first).toMatch(/radial|obturador/i);
    const up = maxillectomyFromDiffs(base, [boneDiff([[-40, -2], [-95, -35], [-30, 16]])]);
    expect(up.orbitalFloorCm2).toBeGreaterThan(1);
    expect(up.vertical).toBe('III');
    expect(up.reconstruction.first).toMatch(/Escápula|DCIA/);
    const bil = maxillectomyFromDiffs(base, [boneDiff([[-40, 40], [-95, -35], [-30, -8]])]);
    expect(['c', 'd']).toContain(bil.horizontal);
    expect(bil.crossesMidline).toBe(true);
  });
  it('sem osso removido → erro', () => {
    expect(() => maxillectomyFromDiffs(base, [])).toThrow(/osso/);
  });
  it('tabela de reconstrução e decisão da órbita', () => {
    expect(brownReconstruction('IV', 'b').first).toMatch(/ALT|reto/);
    expect(orbitDecision({ boneErosionOnly: true }).decision).toBe('preservar');
    expect(orbitDecision({ periorbitaInvaded: true }).decision).toBe('discutir');
    expect(orbitDecision({ extraocularMuscle: true }).decision).toBe('exenterar');
  });
});

describe('implantes na fíbula', () => {
  it('posições, comprimento e desnível', () => {
    const joints: Vec3[] = [[-40, -50, -50], [-10, -75, -50], [20, -75, -50]];
    const p = fibulaImplants(joints, 7, () => -30);
    expect(p.implants.length).toBeGreaterThanOrEqual(4);
    expect(p.implants.every((i) => i.length <= 13 && i.length >= 6)).toBe(true);
    expect(p.meanGapMm).toBeCloseTo(13, 0);
    expect(p.advice.join()).toMatch(/subir a fíbula/);
    const far = fibulaImplants(joints, 7, () => -20);
    expect(far.advice.join()).toMatch(/double-barrel/);
    // nenhum implante a menos de 7 mm de uma osteotomia
    for (const im of p.implants) for (const j of joints) expect(Math.hypot(im.p[0] - j[0], im.p[1] - j[1])).toBeGreaterThanOrEqual(6.9);
  });
});

describe('esvaziamento real vs planeado', () => {
  const lv = neckLevels(vol, seg.labels, structs, seg.depth, names, 0);
  it('nível esvaziado detetado; estrutura sacrificada', () => {
    const post = vol.data.slice();
    const key = [...lv.keys()].find((k) => /^IIA dta/.test(k))!;
    for (const i of lv.get(key)!) if (vol.data[i] < -30) post[i] = 40; // gordura → cicatriz/retalho
    const ijv = voxelsOf(structs, new Set([4]));
    for (const i of ijv) post[i] = -100;
    const r = neckPlannedVsActual({ grid: vol, pre: vol.data, post, levels: lv, planned: [key, 'III dta.'], structures: [{ name: 'Veia jugular interna dta.', voxels: ijv }, { name: 'ECM dta.', voxels: voxelsOf(structs, new Set([13])) }] });
    expect(r.levels.find((l) => l.key === key)!.status).toBe('esvaziado');
    const iii = r.levels.find((l) => l.key === 'III dta.');
    if (iii) expect(iii.agrees).toBe(false);
    expect(r.structures.find((s) => /jugular/.test(s.name))!.preserved).toBe(false);
    expect(r.structures.find((s) => /ECM/.test(s.name))!.preserved).toBe(true);
    expect(r.lines.join()).toMatch(/sacrificadas/);
  });
  it('gânglios por nível e estatística no registo', () => {
    expect(parseNodesByLevel('IIa 1/12; III 0/8; iv: 0/5')).toEqual({ IIA: { pos: 1, total: 12 }, III: { pos: 0, total: 8 }, IV: { pos: 0, total: 5 } });
    const rec = (v: string, risk?: Record<string, number>): OutcomeRecord => ({ id: v, date: '2026-01-01', region: 'esvaziamento cervical', code: 'x', values: { nodesByLevel: v }, suggested: { t: '', n: '', stage: '', risk }, actual: {} });
    const s = outcomeStats([rec('IIa 1/12; III 0/8', { IIa: 30, III: 15 }), rec('IIa 0/10; III 0/6', { IIa: 30 })]);
    const ii = s.levels.find((l) => l.level === 'IIA')!;
    expect(ii.pct).toBe(50);
    expect(ii.predictedPct).toBe(30);
    expect(s.lines.join()).toMatch(/positivos por nível/);
  });
  it('CTV adjuvante: leito 60/66 Gy, níveis 60/54 Gy sem sobreposição', () => {
    const bed = sphereVoxels(vol, [-10, -55, -30], 6);
    const keys = [...lv.keys()];
    const dta = keys.filter((k) => /dta\./.test(k) && /^(IB|IIA|III)/.test(k));
    const esq = keys.filter((k) => /esq\./.test(k) && /^(IIA|III)/.test(k));
    const r = adjuvantCTV({ grid: vol, labels: seg.labels, bed, levels: lv, dissected: dta, elective: esq, pnPositive: ['dta.'], ene: false, closeOrPositiveMargin: true });
    const names2 = r.volumes.map((v) => `${v.name}:${v.doseGy}`);
    expect(names2[0]).toMatch(/66/);
    expect(r.volumes.some((v) => v.doseGy === 60 && /esvaziados dta/.test(v.name))).toBe(true);
    expect(r.volumes.some((v) => v.doseGy === 54 && /eletivo/.test(v.name))).toBe(true);
    const seen = new Set<number>();
    for (const v of r.volumes) for (const i of v.voxels) {
      expect(seen.has(i)).toBe(false);
      seen.add(i);
    }
  });
});

describe('seguimento', () => {
  it('calendário', () => {
    const s = followUpSchedule('2026-01-15', { rt: true, smoker: true, site: 'cavidade oral' });
    expect(s[0].date >= '2026-03-01').toBe(true);
    expect(s.some((x) => /PET-TC/.test(x.what) && x.date.startsWith('2026-04'))).toBe(true);
    expect(s.some((x) => /TSH/.test(x.what))).toBe(true);
    expect(s.some((x) => /baixa dose/.test(x.what))).toBe(true);
    expect(s.filter((x) => x.kind === 'consulta' && x.date < '2027-01-16').length).toBe(7);
  });
  it('comparação de exames', () => {
    const a = { date: '2026-04-01', tumorMl: 2, nodes: [{ center: [-30, -20, -70] as Vec3, shortAxisMm: 8, volumeMm3: 300, level: 'IIa' }, { center: [30, -30, -100] as Vec3, shortAxisMm: 9, volumeMm3: 300, level: 'III' }] };
    const b = { date: '2026-07-01', tumorMl: 2.1, nodes: [{ center: [-31, -21, -71] as Vec3, shortAxisMm: 14, volumeMm3: 900, level: 'IIa' }, { center: [10, -20, -150] as Vec3, shortAxisMm: 11, volumeMm3: 500, level: 'VI' }] };
    const c = compareExams(a, b);
    expect(c.verdict).toBe('suspeita de progressão');
    expect(c.nodes.find((n) => n.level === 'IIa')!.status).toBe('aumentou');
    expect(c.nodes.find((n) => n.level === 'VI')!.status).toBe('novo');
    expect(c.nodes.find((n) => n.level === 'III')!.status).toBe('desapareceu');
  });
});

describe('registo cifrado', () => {
  const bundle: RegistryBundle = { version: 1, exported: '', outcomes: [{ id: 'a', date: '2026-01-01', region: 'tiroide', code: 'X', values: { rln: 'não' }, suggested: { t: '', n: '', stage: '' }, actual: {} }], followUp: { X: [{ date: '2026-01-01', nodes: [], tumorMl: 1 }] } };
  it('cifra, decifra, senha errada, junta sem duplicados', async () => {
    const bytes = await encryptBundle(bundle, 'senha-forte-1');
    expect(new TextDecoder().decode(bytes.slice(0, 6))).toBe('SPREG1');
    expect(new TextDecoder().decode(bytes)).not.toMatch(/tiroide/);
    const back = await decryptBundle(bytes, 'senha-forte-1');
    expect(back.outcomes[0].values.rln).toBe('não');
    await expect(decryptBundle(bytes, 'outra-senha')).rejects.toThrow(/Senha errada/);
    await expect(encryptBundle(bundle, 'curta')).rejects.toThrow(/8 caracteres/);
    const other: RegistryBundle = { ...bundle, outcomes: [...bundle.outcomes, { ...bundle.outcomes[0], id: 'b' }], followUp: { X: [{ date: '2026-02-01', nodes: [], tumorMl: 1 }] } };
    const m = mergeBundles(bundle, other);
    expect(m.added).toBe(1);
    expect(m.addedExams).toBe(1);
    expect(m.bundle.outcomes).toHaveLength(2);
  });
});

describe('vasos recetores e pedículo coerente', () => {
  it('ramos da carótida externa antes da carótida comum; fora do campo após RT', () => {
    const v = [
      { id: 1, name: 'Artéria carótida dta.', kind: 'artéria' as const, distMm: 30 },
      { id: 2, name: 'Artéria facial dta.', kind: 'artéria' as const, distMm: 45 },
      { id: 3, name: 'Artéria cervical transversa dta.', kind: 'artéria' as const, distMm: 80 },
      { id: 4, name: 'Veia jugular interna dta.', kind: 'veia' as const, distMm: 40 },
      { id: 5, name: 'Veia jugular externa dta.', kind: 'veia' as const, distMm: 50 },
    ];
    const r = rankRecipients(v);
    expect(r.find((x) => x.kind === 'artéria')!.name).toMatch(/facial/);
    expect(r.find((x) => x.id === 1)!.anastomosis).toBe('termino-lateral');
    expect(r.find((x) => x.kind === 'veia')!.name).toMatch(/externa/);
    expect(rankRecipients(v, { priorRT: true }).find((x) => x.kind === 'artéria')!.name).toMatch(/cervical transversa/);
  });
  it('pathMm define o pedículo necessário (= geometria)', () => {
    const d: DefectAnalysis = { volumeCm3: 20, centroid: [0, 0, 0], skinAreaCm2: 0, skinLengthMm: 0, skinWidthMm: 0, mucosaAreaCm2: 20, boneVolumeCm3: 0, boneLengthMm: 0, throughAndThrough: false, side: 'dta.', voxels: new Int32Array() };
    const r = rankFreeFlaps(d, [{ id: 1, name: 'Artéria facial', kind: 'artéria', distMm: 30 }], { pathMm: 58 });
    const rf = r.find((x) => x.flap.key === 'rfff')!;
    expect(rf.pedicleNeedMm).toBe(78);
    expect(rf.pedicleSpareMm).toBe(102);
  });
});

void LABEL_SOFT;
