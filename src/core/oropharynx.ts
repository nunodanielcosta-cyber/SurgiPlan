/**
 * Orofaringe — planeamento de cirurgia transoral robótica (TORS) para amígdala/parede lateral e base
 * da língua: subsítio, relação com a carótida interna (incluindo trajeto retrofaríngeo/medializado),
 * artéria lingual (trajeto ESTIMADO a partir do hioide), margem profunda disponível, risco
 * hemorrágico, ligadura transcervical profilática e critérios de exclusão.
 */
import { LABEL_AIR, LABEL_BONE } from './labels';
import {
  centroid, idsMatching, lumenNear, tumorGroups, minDistance, posOf, round, samplePolyline, voxelsOf,
  type Lumen2D, type RegionInput,
} from './hnCommon';
import type { Vec3 } from './volume';

export type OroSubsite = 'amígdala/parede lateral direita' | 'amígdala/parede lateral esquerda' | 'base da língua' | 'parede posterior' | 'palato mole';

export interface OroCriterion {
  text: string;
  ok: boolean | null;
  detail?: string;
}

export interface OroReport {
  zBottom: number;
  zTop: number;
  lumen: { z: number; cx: number; halfW: number; yMin: number; yMax: number }[];
  subsites: { subsite: OroSubsite; pct: number }[];
  main: OroSubsite;
  side: 'direito' | 'esquerdo' | 'bilateral';
  crossesMidline: boolean;
  tumorMl: number;
  maxMm: number;
  ica: { side: 'dta' | 'esq'; tumorMm: number | null; mucosaMm: number | null; retropharyngeal: boolean }[];
  lingual: { side: 'dta' | 'esq'; points: Vec3[]; tumorMm: number | null }[];
  mandibleMm: number | null;
  prevertebralMm: number | null;
  /** margem profunda (lateral) disponível antes da carótida, mm */
  deepMarginMm: number | null;
  bleeding: { risk: 'baixo' | 'moderado' | 'alto'; reasons: string[] };
  ligation: string;
  criteria: OroCriterion[];
  verdict: 'TORS possível' | 'TORS a confirmar' | 'TORS não indicada';
  approach: string[];
  notes: string[];
}

export function oropharynxAnalysis(inp: RegionInput, opts: { exposureDifficult?: boolean | null; exposureNote?: string } = {}): OroReport {
  const { vol, labels, structs, names, midX } = inp;
  const g = vol;
  const [nx, ny, nz] = g.dims, sp = g.spacing, o = g.origin, sl = nx * ny;
  const vx = sp[0] * sp[1] * sp[2];
  const notes: string[] = [];
  const hyo = voxelsOf(structs, idsMatching(names, /hioide|hyoid/i)).map((i) => posOf(g, i));
  if (!hyo.length) throw new Error('Falta a estrutura «Osso hioide» (IA «Ossos e vasos do pescoço» ou «Detetar cartilagens»).');
  const hyoidZ = centroid(hyo)[2];
  const zBottom = hyoidZ, zTop = hyoidZ + 50;

  // ---------- lúmen orofaríngeo por corte (do hioide para cima) ----------
  const k0 = Math.max(0, Math.round((zBottom - o[2]) / sp[2])), k1 = Math.min(nz - 1, Math.round((zTop - o[2]) / sp[2]));
  const iMid = Math.round((midX - o[0]) / sp[0]);
  const lum = new Map<number, Lumen2D>();
  let prev: Lumen2D | null = null;
  for (let k = k0; k <= k1; k++) {
    let l: Lumen2D | null = null;
    if (prev) l = lumenNear(g, labels, k, prev.cx, prev.cy, 10, 1500);
    if (!l) {
      // semente: ar na linha média mais posterior (a via aérea, não a cavidade oral)
      for (let j = ny - 1; j >= 0 && !l; j--) if (labels[k * sl + iMid + nx * j] === LABEL_AIR) l = lumenNear(g, labels, k, midX, o[1] + j * sp[1], 2, 1500);
    }
    if (l) {
      lum.set(k, l);
      prev = l;
    }
  }
  if (lum.size < 5) throw new Error('Lúmen da orofaringe não encontrado (sem ar na TAC?).');
  const lumAt = (z: number): Lumen2D => {
    const k = Math.round((z - o[2]) / sp[2]);
    let best: Lumen2D | null = null;
    for (const [kk, l] of lum) if (!best || Math.abs(kk - k) < Math.abs(best.k - k)) best = l;
    return best!;
  };

  // tumores desta região: centroide entre o hioide e o palato, a < 30 mm do eixo do lúmen
  const groups = tumorGroups(g, structs, names).filter((t) => {
    if (t.c[2] < zBottom - 10 || t.c[2] > zTop + 10) return false;
    const l = lumAt(t.c[2]);
    return Math.hypot(t.c[0] - l.cx, t.c[1] - l.cy) < 30;
  });
  const tumorV = groups.flatMap((t) => t.vox);
  if (tumorV.length < 5) throw new Error('Não há estrutura «Tumor» na orofaringe (entre o hioide e o palato, junto ao lúmen).');
  const tp = tumorV.map((i) => posOf(g, i));

  // ---------- subsítios ----------
  const count = new Map<OroSubsite, number>();
  for (const p of tp) {
    const l = lumAt(p[2]);
    const half = (l.xMax - l.xMin) / 2;
    const dx = p[0] - l.cx;
    let s: OroSubsite;
    if (p[2] > zTop - 8) s = 'palato mole';
    else if (p[1] > l.yMax + 1 && Math.abs(dx) < half + 4) s = 'parede posterior';
    else if (p[1] < l.yMin - 1 && Math.abs(dx) < 16) s = 'base da língua';
    else s = dx < 0 ? 'amígdala/parede lateral direita' : 'amígdala/parede lateral esquerda';
    count.set(s, (count.get(s) ?? 0) + 1);
  }
  const subsites = [...count].map(([subsite, n]) => ({ subsite, pct: round((100 * n) / tp.length, 0) })).sort((a, b) => b.pct - a.pct);
  const main = subsites[0].subsite;
  const xs = tp.map((p) => p[0] - midX);
  const crossesMidline = Math.min(...xs) < -5 && Math.max(...xs) > 5;
  const tc = centroid(tp);
  const side: OroReport['side'] = Math.abs(tc[0] - midX) < 4 || (crossesMidline && Math.abs(tc[0] - midX) < 8) ? 'bilateral' : tc[0] < midX ? 'direito' : 'esquerdo';
  let maxMm = 0;
  const st = Math.max(1, Math.floor(tp.length / 300));
  for (let a = 0; a < tp.length; a += st) for (let b = a + st; b < tp.length; b += st) maxMm = Math.max(maxMm, Math.hypot(tp[a][0] - tp[b][0], tp[a][1] - tp[b][1], tp[a][2] - tp[b][2]));
  maxMm = round(maxMm + sp[0]);

  // ---------- carótidas ----------
  const carIds = idsMatching(names, /carótida|carotid/i, /externa|external/i);
  const car = voxelsOf(structs, carIds).map((i) => posOf(g, i)).filter((p) => p[2] >= zBottom - 15 && p[2] <= zTop + 15);
  const ica: OroReport['ica'] = [];
  for (const s of ['dta', 'esq'] as const) {
    const cs = car.filter((p) => (s === 'dta' ? p[0] < midX : p[0] >= midX));
    if (!cs.length) continue;
    const t = minDistance(tp, cs, 80);
    // distância à mucosa (bordo do lúmen) e medialização
    let muc = Infinity, retro = false;
    for (const p of cs) {
      if (p[2] < zBottom || p[2] > zTop) continue;
      const l = lumAt(p[2]);
      const half = (l.xMax - l.xMin) / 2;
      const dxm = Math.abs(p[0] - l.cx) - half;
      const dy = Math.max(0, l.yMin - p[1], p[1] - l.yMax);
      muc = Math.min(muc, Math.hypot(Math.max(0, dxm), dy));
      if (Math.abs(p[0] - l.cx) < half + 12 && p[1] > l.cy) retro = true;
    }
    ica.push({ side: s, tumorMm: t ? round(t.d) : null, mucosaMm: Number.isFinite(muc) ? round(muc) : null, retropharyngeal: retro });
  }
  if (!ica.length) notes.push('Sem carótidas segmentadas: distâncias à carótida não medidas (IA «Ossos e vasos do pescoço»).');

  // ---------- artéria lingual (estimada) ----------
  const lingual: OroReport['lingual'] = [];
  const hc = centroid(hyo);
  const yBody = Math.min(...hyo.map((p) => p[1]));
  for (const s of ['dta', 'esq'] as const) {
    const lat = s === 'dta' ? -1 : 1;
    const hs = hyo.filter((p) => lat * (p[0] - midX) > 4);
    if (!hs.length) continue;
    const horn = hs.reduce((a, p) => (lat * p[0] > lat * a[0] ? p : a));
    const cs = car.filter((p) => lat * (p[0] - midX) > 0 && Math.abs(p[2] - (hyoidZ + 4)) < 3);
    const origin: Vec3 = cs.length ? (() => { const c = centroid(cs); return [c[0] - lat * 3, c[1] - 3, hyoidZ + 4] as Vec3; })() : [horn[0] + lat * 8, horn[1] + 6, hyoidZ + 4];
    const pts: Vec3[] = [origin, [horn[0], horn[1], hyoidZ + 5], [midX + lat * 15, (horn[1] + yBody) / 2, hyoidZ + 8], [midX + lat * 12, yBody - 12, hyoidZ + 22]];
    const d = minDistance(tp, samplePolyline(pts, 1.5), 80);
    lingual.push({ side: s, points: pts, tumorMm: d ? round(d.d) : null });
  }
  void hc;

  // ---------- osso: mandíbula e pré-vertebral ----------
  const mand = voxelsOf(structs, idsMatching(names, /mandíbula|mandible/i)).map((i) => posOf(g, i));
  const mandD = mand.length ? minDistance(tp, mand, 60) : null;
  // corpo vertebral: osso na linha média atrás do lúmen
  const vert: Vec3[] = [];
  for (const [k, l] of lum) {
    for (let j = Math.round((l.yMax - o[1]) / sp[1]); j < ny; j++) {
      let hit = false;
      for (let i = iMid - 8; i <= iMid + 8; i++) if (labels[k * sl + i + nx * j] === LABEL_BONE) {
        vert.push([o[0] + i * sp[0], o[1] + j * sp[1], o[2] + k * sp[2]]);
        hit = true;
      }
      if (hit) break;
    }
  }
  const prevD = vert.length ? minDistance(tp, vert, 60) : null;

  // ---------- margem, hemorragia, critérios ----------
  const tumorSideIca = ica.filter((c) => side === 'bilateral' || (side === 'direito' ? c.side === 'dta' : c.side === 'esq'));
  const icaMin = tumorSideIca.length ? Math.min(...tumorSideIca.map((c) => c.tumorMm ?? Infinity)) : Infinity;
  const retro = ica.some((c) => c.retropharyngeal);
  const lingMin = lingual.length ? Math.min(...lingual.map((l) => l.tumorMm ?? Infinity)) : Infinity;
  const deepMarginMm = Number.isFinite(icaMin) ? round(Math.max(0, icaMin - 2)) : null;
  const bReasons: string[] = [];
  let risk: OroReport['bleeding']['risk'] = 'baixo';
  const up = (r: typeof risk) => {
    if (r === 'alto' || (r === 'moderado' && risk === 'baixo')) risk = r;
  };
  if (icaMin < 5) {
    up('alto');
    bReasons.push(`Carótida interna a ${round(icaMin)} mm do tumor.`);
  } else if (icaMin < 10) {
    up('moderado');
    bReasons.push(`Carótida interna a ${round(icaMin)} mm do tumor.`);
  }
  if (retro) {
    up('alto');
    bReasons.push('Carótida medializada/retrofaríngea no campo transoral.');
  }
  if (lingMin < 5) {
    up(main === 'base da língua' ? 'alto' : 'moderado');
    bReasons.push(`Trajeto estimado da artéria lingual a ${round(lingMin)} mm.`);
  } else if (lingMin < 10) {
    up('moderado');
    bReasons.push(`Trajeto estimado da artéria lingual a ${round(lingMin)} mm.`);
  }
  if (maxMm > 40) {
    up('moderado');
    bReasons.push(`Tumor com ${maxMm} mm (> 4 cm).`);
  }
  if (!bReasons.length) bReasons.push('Sem vasos maiores a < 10 mm do tumor.');
  const ligation = risk === 'baixo' && maxMm <= 20
    ? 'Ligadura transcervical profilática opcional (tumor pequeno, vasos afastados).'
    : 'Ligadura transcervical profilática dos ramos da carótida externa (lingual, facial, faríngea ascendente) no tempo do esvaziamento — reduz a hemorragia pós-operatória grave.';
  const criteria: OroCriterion[] = [
    { text: 'Carótida interna sem trajeto retrofaríngeo no campo', ok: ica.length ? !retro : null },
    { text: 'Carótida interna a > 5 mm do tumor (margem profunda possível)', ok: Number.isFinite(icaMin) ? icaMin > 5 : null, detail: Number.isFinite(icaMin) ? `${round(icaMin)} mm` : 'sem carótida segmentada' },
    { text: 'Sem contacto com a mandíbula', ok: mandD ? mandD.d > 2 : null, detail: mandD ? `${round(mandD.d)} mm` : undefined },
    { text: 'Sem fixação pré-vertebral', ok: prevD ? prevD.d > 3 : null, detail: prevD ? `${round(prevD.d)} mm` : undefined },
    { text: 'Base da língua: não atravessa amplamente a linha média', ok: main === 'base da língua' ? !crossesMidline : true, detail: crossesMidline ? 'atravessa a linha média — risco funcional (deglutição) se ressecção bilateral > 50 %' : undefined },
    { text: 'Exposição transoral adequada', ok: opts.exposureDifficult === undefined || opts.exposureDifficult === null ? null : !opts.exposureDifficult, detail: opts.exposureNote },
  ];
  const fails = criteria.filter((c) => c.ok === false).length;
  const hard = (retro || icaMin <= 2 || (prevD !== null && prevD.d <= 3) || (mandD !== null && mandD.d <= 2));
  const verdict: OroReport['verdict'] = hard ? 'TORS não indicada' : fails || criteria.some((c) => c.ok === null) ? 'TORS a confirmar' : 'TORS possível';
  const approach: string[] = [];
  if (main.startsWith('amígdala')) approach.push('Amigdalectomia radical transoral (constritor superior como margem profunda; gordura parafaríngea se necessário).');
  if (main === 'base da língua') approach.push('Ressecção da base da língua com margens de 1 cm à mucosa; identificar a artéria lingual/dorsal lingual antes da secção profunda.');
  if (main === 'parede posterior') approach.push('Ressecção da parede posterior até à fáscia pré-vertebral (margem profunda limitada).');
  if (main === 'palato mole') approach.push('Ressecção do palato mole: prever obturador/retalho se > 1/3 do palato.');
  approach.push('Afastador: FK/Feyh-Kastenbauer ou Crowe-Davis; posição em hiperextensão moderada.');
  if (verdict === 'TORS não indicada') approach.push('Alternativa: via transcervical/transmandibular ou tratamento não cirúrgico (RT/QRT).');
  return {
    zBottom: round(zBottom), zTop: round(zTop),
    lumen: [...lum.values()].map((l) => ({ z: round(l.z), cx: round(l.cx), halfW: round((l.xMax - l.xMin) / 2), yMin: round(l.yMin), yMax: round(l.yMax) })),
    subsites, main, side, crossesMidline, tumorMl: round((tp.length * vx) / 1000, 1), maxMm, ica, lingual,
    mandibleMm: mandD ? round(mandD.d) : null, prevertebralMm: prevD ? round(prevD.d) : null, deepMarginMm,
    bleeding: { risk, reasons: bReasons }, ligation, criteria, verdict, approach, notes,
  };
}
