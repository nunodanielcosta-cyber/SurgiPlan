/**
 * Pele (CBC, CEC, melanoma) e glândula submandibular.
 *  - margens clínicas recomendadas por histologia (NCCN/EADO), zona H da face;
 *  - drenagem linfática provável para o gânglio sentinela a partir da localização da lesão;
 *  - ligação aos retalhos locais pelo diâmetro do defeito previsto;
 *  - glândula submandibular: excisão simples vs esvaziamento do nível I, nervos em risco.
 */
import { centroid, dist, idsMatching, minDistance, posOf, round, tumorGroups, voxelsOf, type RegionInput } from './hnCommon';
import type { Vec3 } from './volume';

export type SkinHistology = 'CBC' | 'CEC' | 'melanoma in situ' | 'melanoma';

export interface SkinLesionInput {
  histology: SkinHistology;
  /** diâmetro clínico (mm) */
  diameterMm: number;
  /** espessura de Breslow (mm) — melanoma */
  breslowMm?: number;
  ulcerated?: boolean;
  /** CEC: fatores de alto risco */
  perineural?: boolean;
  poorlyDifferentiated?: boolean;
  recurrent?: boolean;
  immunosuppressed?: boolean;
  /** posição da lesão no doente (LPS, mm) — opcional: a zona e a drenagem calculam-se a partir dela */
  position?: Vec3;
}

export interface SkinPlan {
  zone: string;
  hZone: boolean;
  risk: 'baixo' | 'alto';
  marginMm: [number, number];
  defectMm: number;
  technique: string;
  t: string | null;
  sentinel: { indicated: boolean; why: string; basins: string[] };
  flaps: string[];
  notes: string[];
}

/** Zona anatómica da face/couro cabeludo a partir da posição relativa (LPS: y− anterior, z+ superior). */
export function faceZone(p: Vec3, ref: { midX: number; eyeZ: number; mouthZ: number; earY: number }): string {
  const dx = Math.abs(p[0] - ref.midX);
  if (p[2] > ref.eyeZ + 35) return p[1] > ref.earY ? 'couro cabeludo posterior' : 'couro cabeludo anterior/fronte';
  if (p[1] > ref.earY - 8) return dx > 50 ? 'pavilhão auricular / pré-auricular' : 'occipital / pescoço posterior';
  if (p[2] > ref.eyeZ + 12) return 'fronte';
  if (p[2] > ref.eyeZ - 12) return dx < 14 ? 'nariz (dorso/canto)' : dx < 40 ? 'pálpebras / periorbitária' : 'têmpora';
  if (p[2] > ref.mouthZ + 8) return dx < 14 ? 'nariz (ponta/asa)' : dx < 45 ? 'malar / bochecha' : 'pré-auricular';
  if (p[2] > ref.mouthZ - 12) return dx < 25 ? 'lábios' : 'bochecha inferior';
  if (p[2] > ref.mouthZ - 35) return 'mento / região mandibular';
  return 'pescoço';
}

const H_ZONE = /nariz|pálpebra|periorbit|lábio|pavilhão|pré-auricular|têmpora|mento/;

const BASINS: [RegExp, string[]][] = [
  [/couro cabeludo anterior|fronte|têmpora/, ['Parótida/intraparotídeos', 'Pré-auricular', 'Nível II']],
  [/couro cabeludo posterior|occipital/, ['Occipitais', 'Retroauriculares', 'Nível V (posterior)', 'Nível II']],
  [/pálpebra|periorbit|malar|bochecha|pré-auricular|pavilhão/, ['Parótida/intraparotídeos', 'Nível II', 'Nível Ib']],
  [/nariz|lábio/, ['Nível Ib (submandibular)', 'Bucinador/facial', 'Nível Ia', 'Contralateral se linha média']],
  [/mento|mandibular/, ['Nível Ia', 'Nível Ib', 'Nível II']],
  [/pescoço/, ['Nível II–IV', 'Nível V']],
];

export function skinPlan(l: SkinLesionInput, zone: string): SkinPlan {
  const hZone = H_ZONE.test(zone);
  const notes: string[] = [];
  let risk: SkinPlan['risk'] = 'baixo';
  let margin: [number, number];
  let t: string | null = null;
  if (l.histology === 'CBC') {
    risk = hZone || l.diameterMm >= 20 || l.recurrent ? 'alto' : 'baixo';
    margin = risk === 'baixo' ? [4, 4] : [6, 10];
    if (risk === 'alto') notes.push('CBC de alto risco (zona H / ≥ 2 cm / recidiva): cirurgia de Mohs ou controlo de margens (CCPDMA).');
  } else if (l.histology === 'CEC') {
    risk = hZone || l.diameterMm >= 20 || l.perineural || l.poorlyDifferentiated || l.recurrent || l.immunosuppressed ? 'alto' : 'baixo';
    margin = risk === 'baixo' ? [4, 6] : [6, 10];
    t = l.diameterMm > 40 ? 'T3' : l.diameterMm > 20 ? 'T2' : 'T1';
    if (l.perineural) { t = 'T3'; notes.push('Invasão perineural: RM do trajeto nervoso; RT adjuvante.'); }
    if (risk === 'alto') notes.push('CEC de alto risco: Mohs/controlo de margens; considerar ecografia cervical e parótida.');
  } else if (l.histology === 'melanoma in situ') {
    margin = [5, 10];
    t = 'Tis';
    notes.push('Lentigo maligno da face: margem de 5–10 mm com controlo («slow Mohs») por limites mal definidos.');
  } else {
    const b = l.breslowMm ?? 0;
    margin = b <= 1 ? [10, 10] : b <= 2 ? [10, 20] : [20, 20];
    t = b <= 1 ? (b < 0.8 && !l.ulcerated ? 'T1a' : 'T1b') : b <= 2 ? (l.ulcerated ? 'T2b' : 'T2a') : b <= 4 ? (l.ulcerated ? 'T3b' : 'T3a') : l.ulcerated ? 'T4b' : 'T4a';
    risk = b > 1 || l.ulcerated ? 'alto' : 'baixo';
    if (hZone && margin[0] > 10) notes.push('Na face, margens de 2 cm podem não ser possíveis sem mutilação: ≥ 1 cm com controlo de margens é aceitável.');
  }
  const defectMm = round(l.diameterMm + 2 * margin[0], 0);
  // gânglio sentinela
  let sentinel = { indicated: false, why: '', basins: [] as string[] };
  if (l.histology === 'melanoma') {
    const ok = (l.breslowMm ?? 0) >= 0.8 || l.ulcerated;
    sentinel = { indicated: !!ok, why: ok ? 'Melanoma ≥ T1b (Breslow ≥ 0,8 mm ou ulcerado): biópsia do gânglio sentinela.' : 'Melanoma T1a: sentinela não indicado por rotina.', basins: [] };
  } else if (l.histology === 'CEC' && risk === 'alto' && (l.diameterMm > 20 || l.perineural)) {
    sentinel = { indicated: true, why: 'CEC de alto risco (T2–T3): gânglio sentinela a considerar (evidência limitada).', basins: [] };
  } else sentinel.why = l.histology === 'CBC' ? 'CBC: metastização excecional.' : 'Baixo risco: não indicado.';
  sentinel.basins = BASINS.find(([re]) => re.test(zone))?.[1] ?? ['Nível II', 'Parótida'];
  if (sentinel.indicated) notes.push('Linfocintigrafia com SPECT-TC antes: na cabeça e pescoço a drenagem é imprevisível em ~30 % (bacias múltiplas/contralaterais).');
  // retalhos locais pela dimensão do defeito e zona
  const flaps: string[] = [];
  const d = defectMm;
  if (/nariz/.test(zone)) {
    if (d <= 15) flaps.push('Bilobado (Zitelli)', 'Enxerto de pele total');
    else if (d <= 25) flaps.push('Retalho nasogeniano', 'Retalho dorsal nasal (Rieger)');
    else flaps.push('Retalho frontal paramediano', 'Reconstrução por subunidades');
  } else if (/pálpebra|periorbit/.test(zone)) {
    flaps.push(d <= 15 ? 'Encerramento direto / pentágono' : 'Retalho de Tenzel / Mustardé', 'Enxerto de pele total (pálpebra contralateral/retroauricular)');
  } else if (/lábio/.test(zone)) {
    flaps.push(d <= 15 ? 'Cunha em V/W (≤ 1/3 do lábio)' : d <= 30 ? 'Abbé / Estlander' : 'Karapandzic / Gillies / Bernard–Burow');
  } else if (/couro cabeludo/.test(zone)) {
    flaps.push(d <= 30 ? 'Rotação / O-to-Z' : 'Retalhos de rotação múltiplos ou enxerto; retalho livre (ALT/grande dorsal) se > 10 cm ou osso exposto');
  } else if (/fronte|têmpora/.test(zone)) {
    flaps.push(d <= 30 ? 'Avanço em H / A-to-T' : 'Rotação / enxerto de pele');
  } else {
    flaps.push(d <= 20 ? 'Romboide (Limberg) / avanço' : d <= 40 ? 'Rotação cervicofacial' : 'Cervicofacial alargado / retalho livre fino (antebraço radial, ALT)');
  }
  flaps.push('Simule no separador «Retalhos locais» com o diâmetro do defeito previsto.');
  return { zone, hZone, risk, marginMm: margin, defectMm: d, technique: risk === 'alto' && l.histology !== 'melanoma' ? 'Mohs / margens controladas' : 'Excisão alargada com margens clínicas', t, sentinel, flaps, notes };
}

/** Referências faciais a partir da segmentação (globos, mandíbula, parótidas). */
export function faceReference(inp: RegionInput): { midX: number; eyeZ: number; mouthZ: number; earY: number } {
  const { vol: g, structs, names, midX } = inp;
  const p = (re: RegExp) => voxelsOf(structs, idsMatching(names, re)).filter((_, q) => q % 5 === 0).map((i) => posOf(g, i));
  const globes = p(/globo|eye|olho/i);
  const mand = p(/^mandíbula|mandible/i);
  const par = p(/parótida|parotid/i);
  const eyeZ = globes.length ? centroid(globes)[2] : 22;
  const mandTop = mand.length ? Math.max(...mand.filter((q) => q[1] < -50).map((q) => q[2]), -40) : -40;
  return { midX, eyeZ, mouthZ: mandTop + 14, earY: par.length ? centroid(par)[1] : -4 };
}

// ---------------------------------------------------------------- glândula submandibular
export interface SubmandibularReport {
  side: 'direita' | 'esquerda';
  glandMl: number;
  tumorMl: number;
  tumorMaxMm: number;
  /** tumor confinado à glândula? */
  confined: boolean;
  /** distâncias (mm) */
  toMandibleMm: number | null;
  toFacialVesselsMm: number | null;
  operation: string;
  nerves: { name: string; risk: 'alto' | 'moderado' | 'baixo'; how: string }[];
  notes: string[];
}

export function submandibularAnalysis(inp: RegionInput, o: { malignant?: boolean } = {}): SubmandibularReport {
  const { vol: g, structs, names, midX } = inp;
  const sp = g.spacing, vx = sp[0] * sp[1] * sp[2];
  const glandIds = idsMatching(names, /submandibular/i);
  if (!glandIds.size) throw new Error('Não há glândula submandibular segmentada (IA «Glândulas e cavidades da cabeça»).');
  const tg = tumorGroups(g, structs, names);
  const glandsBy = [...glandIds].map((id) => ({ id, pts: voxelsOf(structs, new Set([id])).map((i) => posOf(g, i)) })).filter((x) => x.pts.length);
  if (!glandsBy.length) throw new Error('A glândula submandibular está vazia.');
  // tumor mais perto de uma das glândulas
  let best: { t: (typeof tg)[number]; gl: (typeof glandsBy)[number]; d: number } | null = null;
  for (const t of tg) for (const gl of glandsBy) {
    const d = dist(t.c, centroid(gl.pts));
    if (d < 35 && (!best || d < best.d)) best = { t, gl, d };
  }
  if (!best) throw new Error('Não há «Tumor» junto de uma glândula submandibular.');
  const tp = best.t.vox.map((i) => posOf(g, i));
  const gp = best.gl.pts;
  const gc = centroid(gp);
  const side = gc[0] < midX ? 'direita' : 'esquerda';
  // confinado: ≥ 90 % dos voxels do tumor dentro da caixa da glândula alargada 2 mm
  const bb = [0, 1, 2].map((a) => [Math.min(...gp.map((p) => p[a])) - 2, Math.max(...gp.map((p) => p[a])) + 2]);
  const inBox = tp.filter((p) => p.every((v, a) => v >= bb[a][0] && v <= bb[a][1])).length / tp.length;
  const confined = inBox >= 0.9;
  let maxMm = 0;
  const st = Math.max(1, Math.floor(tp.length / 200));
  for (let a = 0; a < tp.length; a += st) for (let b = a + st; b < tp.length; b += st) maxMm = Math.max(maxMm, dist(tp[a], tp[b]));
  const ptsOf = (re: RegExp) => voxelsOf(structs, idsMatching(names, re)).filter((_, q) => q % 3 === 0).map((i) => posOf(g, i)).filter((p) => Math.sign(p[0] - midX) === Math.sign(gc[0] - midX));
  const md = minDistance(tp, ptsOf(/^mandíbula|mandible/i), 60);
  const fv = minDistance(tp, ptsOf(/facial (a|v)|artéria facial|veia facial/i), 60);
  const malignant = !!o.malignant || !confined;
  const operation = malignant
    ? 'Esvaziamento do nível I (Ia–Ib) em bloco com a glândula ± II–III; ressecar nervo lingual/hipoglosso só se invadido (RM). Se carcinoma adenoide cístico: margens do nervo lingual.'
    : 'Excisão da glândula submandibular (sialadenectomia) por via cervical, incisão 3–4 cm abaixo do bordo da mandíbula.';
  const nerves: SubmandibularReport['nerves'] = [
    { name: 'Ramo marginal mandibular do VII', risk: md && md.d < 10 ? 'alto' : 'moderado', how: 'Incisão 2 dedos abaixo da mandíbula; laquear a veia facial baixo e rebater para cima (Hayes Martin).' },
    { name: 'Nervo lingual', risk: malignant ? 'alto' : 'moderado', how: 'Identificar no gânglio submandibular; laquear o ramo glandular antes de seccionar.' },
    { name: 'Nervo hipoglosso (XII)', risk: malignant ? 'moderado' : 'baixo', how: 'Profundo ao tendão do digástrico, sob a veia ranina; não laquear às cegas.' },
  ];
  const notes: string[] = [];
  if (!confined) notes.push('Tumor ultrapassa a cápsula: tratar como maligno até prova em contrário (PAAF/biópsia por agulha grossa).');
  if (maxMm > 40) notes.push('> 4 cm: T3 se maligno.');
  return {
    side, glandMl: round((gp.length * vx) / 1000, 1), tumorMl: round((tp.length * vx) / 1000, 1), tumorMaxMm: round(maxMm + sp[0]), confined,
    toMandibleMm: md ? round(md.d) : null, toFacialVesselsMm: fv ? round(fv.d) : null, operation, nerves, notes,
  };
}
