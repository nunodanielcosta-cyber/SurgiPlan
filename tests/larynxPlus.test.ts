import { describe, expect, it } from 'vitest';
import { makePhantomWithStructures, PHANTOM_STRUCTURES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { larynxFrame, pharynxDefect, resectionMask, stageT, tumorExtent, tumorIdsFrom, type ClinicalInput } from '../src/core/larynx';
import {
  applyEndoscopy, autoCartilage, cartilageSigns, doseRisk, flapDesign, flapTemplateSVG, mriAssessment, partialPlan, recipientVessels, registryCSV, registryStats,
  transoralPlan, type LarynxRecord,
} from '../src/core/larynxPlus';
import { LABEL_FAT, LABEL_SOFT } from '../src/core/labels';

const { volume: vol, structs } = makePhantomWithStructures(1.2);
const seg = segment(vol, defaultSegParams(vol));
const names = new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name]));
const inp = { vol, labels: seg.labels, structs, names, midX: 0 };
const clin: ClinicalInput = { mobility: 'normal', arytenoidFixed: false, priorRT: false, lungOk: true };
const f = larynxFrame(inp)!;
const tIds = tumorIdsFrom(names);
const e = tumorExtent(inp, f, tIds)!;
const idOf = (re: RegExp) => [...names].find(([, n]) => re.test(n))![0];

describe('cartilagens automáticas', () => {
  const a = autoCartilage(vol, seg.labels, 0);
  const overlap = (idx: number[], id: number) => {
    let tp = 0, truth = 0;
    for (const i of idx) if (structs[i] === id) tp++;
    for (let i = 0; i < structs.length; i++) if (structs[i] === id) truth++;
    return { prec: tp / Math.max(1, idx.length), rec: tp / truth };
  };
  it('cricoide, tiroide e hioide', () => {
    console.log(a.notes, a.cricoidZ, a.thyroidZ, a.hyoidZ, a.cricoid.length, a.thyroid.length, a.hyoid.length);
    const cr = overlap(a.cricoid, idOf(/cricoide/));
    const th = overlap(a.thyroid, idOf(/tiroide$/i.test('Cartilagem tiroide') ? /Cartilagem tiroide/ : /x/));
    console.log('cricoide', cr, 'tiroide', th);
    expect(cr.prec).toBeGreaterThan(0.7);
    expect(cr.rec).toBeGreaterThan(0.4);
    expect(th.prec).toBeGreaterThan(0.7);
    expect(th.rec).toBeGreaterThan(0.4);
    expect(Math.abs(a.hyoidZ! + 78)).toBeLessThan(4);
  });
  it('sinais de invasão: sem assimetria no fantoma', () => {
    const s = cartilageSigns(vol, structs, names, tIds, 0);
    console.log(JSON.stringify(s));
    expect(s.length).toBeGreaterThan(0);
    for (const x of s) expect(x.sign).toBe('sem alteração');
  });
  it('lise simulada é detetada', () => {
    const v2 = { ...vol, data: vol.data.slice() };
    const thId = idOf(/Cartilagem tiroide/);
    for (let i = 0; i < structs.length; i++) if (structs[i] === thId && v2.data[i] > 0) {
      // lado direito (x < 0) perde densidade
      const x = vol.origin[0] + (i % vol.dims[0]) * vol.spacing[0];
      if (x < 0) v2.data[i] -= 300;
    }
    const s = cartilageSigns(v2, structs, names, tIds, 0);
    expect(s.find((x) => /tiroide/.test(x.cartilage))!.sign).toBe('lise / erosão');
  });
});

describe('RM registada', () => {
  it('T1: gordura dos espaços', () => {
    const t1 = new Float32Array(seg.labels.length);
    for (let i = 0; i < t1.length; i++) t1[i] = seg.labels[i] === LABEL_FAT ? 900 : seg.labels[i] === LABEL_SOFT ? 300 : 100;
    const r = mriAssessment(t1, vol, seg.labels, structs, names, f, 'T1');
    console.log(JSON.stringify(r));
    expect(r.length).toBeGreaterThan(0);
  });
  it('T2: cartilagem com sinal do tumor = invasão provável', () => {
    const t2 = new Float32Array(seg.labels.length).fill(200);
    for (let i = 0; i < t2.length; i++) if (tIds.has(structs[i]) || /cartilagem/i.test(names.get(structs[i]) ?? '')) t2[i] = 600;
    const r = mriAssessment(t2, vol, seg.labels, structs, names, f, 'T2');
    console.log(JSON.stringify(r));
    expect(r.some((x) => x.level === 'warn' && /Becker/.test(x.note))).toBe(true);
  });
});

describe('mapa endoscópico', () => {
  it('supraglote com 2 subsítios finos → T2; só epiglote → T1', () => {
    const one = applyEndoscopy(null, { 'epi-i': true })!;
    expect(stageT(one, clin).t).toBe('T1');
    const two = applyEndoscopy(null, { 'epi-i': true, 'fc-r': true })!;
    expect(stageT(two, clin).t).toBe('T2');
  });
  it('glote: uma corda T1a, duas T1b', () => {
    expect(stageT(applyEndoscopy(null, { 'vc-r': true })!, clin).t).toBe('T1a');
    expect(stageT(applyEndoscopy(null, { 'vc-r': true, 'vc-l': true })!, clin).t).toBe('T1b');
  });
  it('junta à TAC e tira a ressalva da mucosa', () => {
    const m = applyEndoscopy(e, { 'pir-r': true })!;
    expect(m.bySubsite.some((s) => s.subsite === 'seio piriforme direito' && s.endo)).toBe(true);
    expect(stageT(m, clin).caveats.some((c) => /mucosa superficial/.test(c))).toBe(false);
  });
});

describe('cirurgia transoral, parciais, retalho, dose, registo', () => {
  it('TLM/TORS', () => {
    const t = transoralPlan(inp, f, e, { rating: 'intermédia', axisAngleDeg: 40 });
    console.log(JSON.stringify(t));
    expect(t.scope).toMatch(/comissura anterior|Weerda|Kleinsasser/);
    expect(t.lines.some((l) => /Car[óo]tida/i.test(l.label))).toBe(true);
  });
  it('supracricoide: pexia e tensão', () => {
    const p = partialPlan(f, 'chep')!;
    expect(p.gapMm!).toBeGreaterThan(30);
    expect(p.gapMm!).toBeLessThan(50);
    expect(p.tension).toBe('moderada');
    expect(p.steps.length).toBeGreaterThan(4);
    expect(partialPlan(f, 'supraglotica')!.gapMm!).toBeLessThan(p.gapMm!);
    expect(partialPlan(f, 'total')).toBeNull();
  });
  it('retalho e molde', () => {
    const m = resectionMask(inp, f, 'faringolaringectomia', 'direito', e);
    const d = pharynxDefect(vol, f, m, false);
    const fd = flapDesign(d, false);
    expect(fd.kind).toBe('tubular');
    expect(fd.widthMm).toBe(100);
    const svg = flapTemplateSVG(fd, 'ALT');
    expect(svg).toMatch(/width="124mm"/);
    const patch = flapDesign({ ...d, circumferential: false, remainingMm: 40 }, false);
    expect(patch.kind).toBe('remendo');
    expect(patch.widthMm).toBe(60);
    const v = recipientVessels(structs, names, vol, [0, -20, -110]);
    console.log(v);
    expect(v[0].name).toMatch(/car[óo]tida|jugular/i);
  });
  it('dose de radioterapia', () => {
    const hi = doseRisk(f, () => 66, [0, -60, -134], false);
    expect(hi.risk).toBe('alto');
    expect(hi.lines.join(' ')).toMatch(/peitoral/);
    expect(doseRisk(f, () => null, null, false).risk).toBe('baixo');
    expect(doseRisk(f, () => null, null, true).risk).toBe('moderado');
  });
  it('registo', () => {
    const r = (o: Partial<LarynxRecord>): LarynxRecord => ({ date: '2026-01-01', tSuggested: 'T3', technique: 'Laringectomia total', marginPlannedMm: 6, prosthesisSuggested: 8, reconstruction: '', pT: '', margins: '', fistula: '', stomaStenosis: '', prosthesisActual: null, voice: '', fois: null, ...o });
    const st = registryStats([r({ pT: 'pT3', prosthesisActual: 10, fistula: 'não', margins: 'R0 (≥ 5 mm)' }), r({ pT: 'pT4a', prosthesisActual: 8, fistula: 'sim', margins: 'R1' })]);
    expect(st.n).toBe(2);
    expect(st.tAgree).toBe(50);
    expect(st.prosthesisDiff).toBe(1);
    expect(st.fistulaPct).toBe(50);
    expect(registryCSV([r({ technique: 'a;b' })])).toMatch(/"a;b"/);
  });
});
