/**
 * Base do crânio lateral e central: nasofaringe, espaço parafaríngeo (pré/pós-estiloide), fossa
 * infratemporal e osso temporal (estadiamento de Pittsburgh do carcinoma do canal auditivo externo).
 *
 * A parte geométrica classifica o compartimento do tumor pelas relações com a via aérea, a carótida,
 * a parótida e o ramo da mandíbula, mede as distâncias a essas estruturas e propõe corredores
 * endoscópicos (endonasal, transpterigoide, Denker) e abordagens laterais (pré-auricular /
 * infratemporal, transcervical, transmandibular). As estruturas da base (forâmenes oval e redondo,
 * trompa de Eustáquio, carótida petrosa) não se segmentam por omissão: quando há estruturas com esses
 * nomes (IA ou manual) usam-se; senão, a posição é estimada a partir da via aérea e da carótida e
 * marcada como tal.
 */
import { centroid, dist, idsMatching, minDistance, posOf, round, tumorGroups, voxelsOf, type RegionInput } from './hnCommon';
import type { Vec3 } from './volume';

export type SkullBaseCompartment = 'nasofaringe' | 'parafaríngeo pré-estiloide' | 'parafaríngeo pós-estiloide' | 'fossa infratemporal' | 'fossa pterigopalatina';

export interface Landmark { name: string; p: Vec3; estimated: boolean }

export interface SkullBaseReport {
  compartment: SkullBaseCompartment;
  side: 'direito' | 'esquerdo' | 'mediano';
  maxMm: number;
  volumeMl: number;
  centroid: Vec3;
  distances: { name: string; mm: number | null; note?: string }[];
  /** marcos (reais ou estimados) para mostrar no 3D */
  landmarks: Landmark[];
  carotidDisplaced: 'anterior' | 'posterior' | 'medial' | 'lateral' | 'não';
  approaches: { name: string; fit: 'preferida' | 'alternativa' | 'não indicada'; why: string }[];
  notes: string[];
}

const SIDE = (x: number, mid: number) => (Math.abs(x - mid) < 6 ? 'mediano' : x < mid ? 'direito' : 'esquerdo') as SkullBaseReport['side'];

export function skullBaseAnalysis(inp: RegionInput): SkullBaseReport {
  const { vol: g, structs, names, midX } = inp;
  const sp = g.spacing;
  const pts = (re: RegExp, not?: RegExp, every = 2) => voxelsOf(structs, idsMatching(names, re, not)).filter((_, q) => q % every === 0).map((i) => posOf(g, i));
  const mand = pts(/^mandíbula|mandible/i, undefined, 3);
  const hyo = pts(/hioide|hyoid/i);
  const hyoidZ = hyo.length ? centroid(hyo)[2] : -80;
  // tumores acima do hioide + 45 mm e fora da cavidade oral (acima do palato ou atrás da arcada)
  const yFront = mand.length ? Math.min(...mand.map((p) => p[1])) : -88;
  const mandTop = mand.length ? Math.max(...mand.filter((p) => p[1] < yFront + 20).map((p) => p[2])) : -40;
  const palateZ = mandTop + 16;
  const groups = tumorGroups(g, structs, names).filter((t) => t.c[2] > hyoidZ + 45 && (t.c[2] > palateZ || t.c[1] > yFront + 55));
  const vox = groups.flatMap((t) => t.vox);
  if (vox.length < 5) throw new Error('Não há «Tumor» na base do crânio / nasofaringe / espaço parafaríngeo (acima do palato, atrás da arcada).');
  const tp = vox.map((i) => posOf(g, i));
  const c = centroid(tp);
  const side = SIDE(c[0], midX);
  const lat = side === 'esquerdo' ? 1 : side === 'direito' ? -1 : c[0] >= midX ? 1 : -1;
  const sideRe = lat > 0 ? /esq|left|\bl\b/i : /dir|dta|right|\br\b/i;
  const onSide = (re: RegExp) => {
    const ids = idsMatching(names, re);
    const s = [...ids].filter((id) => sideRe.test(names.get(id) ?? ''));
    const use = new Set(s.length ? s : ids);
    return voxelsOf(structs, use).filter((_, q) => q % 2 === 0).map((i) => posOf(g, i)).filter((p) => Math.sign(p[0] - midX) === lat || Math.abs(p[0] - midX) < 3);
  };
  const ica = onSide(/carótida interna|internal carotid|carótida(?! externa)|carotid(?! ext)/i).filter((p) => p[2] > c[2] - 60);
  const ijv = onSide(/jugular/i).filter((p) => p[2] > c[2] - 60);
  const parotid = onSide(/parótida|parotid/i);
  const ramus = mand.filter((p) => Math.sign(p[0] - midX) === lat && p[1] > -35);
  let maxMm = 0;
  const st = Math.max(1, Math.floor(tp.length / 250));
  for (let a = 0; a < tp.length; a += st) for (let b = a + st; b < tp.length; b += st) maxMm = Math.max(maxMm, dist(tp[a], tp[b]));
  maxMm = round(maxMm + sp[0]);
  const tpS = tp.filter((_, q) => q % 2 === 0);
  const dTo = (b: Vec3[]) => {
    const r = b.length ? minDistance(tpS, b, 80) : null;
    return r ? round(Math.max(0, r.d - sp[0] / 2)) : null;
  };
  // via aérea (nasofaringe) — ar perto da linha média, à altura do tumor
  const airPts: Vec3[] = [];
  {
    const [nx, ny] = g.dims;
    const k = Math.round((c[2] - g.origin[2]) / sp[2]);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = g.origin[0] + i * sp[0], y = g.origin[1] + j * sp[1];
      if (Math.abs(x - midX) > 10 || y < c[1] - 40 || y > c[1] + 40) continue;
      const id = i + nx * (j + ny * k);
      if (inp.labels[id] === 5) airPts.push([x, y, c[2]]);
    }
  }
  const airC = airPts.length ? centroid(airPts) : ([midX, c[1], c[2]] as Vec3);
  const icaC = ica.length ? centroid(ica.filter((p) => Math.abs(p[2] - c[2]) < 15).length ? ica.filter((p) => Math.abs(p[2] - c[2]) < 15) : ica) : null;
  const parC = parotid.length ? centroid(parotid) : null;
  // ---------- compartimento ----------
  const dxMid = Math.abs(c[0] - midX);
  let compartment: SkullBaseCompartment;
  let carotidDisplaced: SkullBaseReport['carotidDisplaced'] = 'não';
  const dAir = airPts.length ? Math.min(...airPts.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1]))) : 99;
  if (dxMid < 16 && dAir < 14) compartment = 'nasofaringe';
  else if (icaC && c[1] > icaC[1] + 2 && dxMid < Math.abs(icaC[0] - midX) + 8) {
    compartment = 'parafaríngeo pós-estiloide';
    carotidDisplaced = 'anterior';
  } else if (c[1] < airC[1] - 18 && dxMid > 18) compartment = c[1] < airC[1] - 32 && dxMid < 30 ? 'fossa pterigopalatina' : 'fossa infratemporal';
  else {
    compartment = 'parafaríngeo pré-estiloide';
    if (icaC && Math.abs(c[1] - icaC[1]) < 25) carotidDisplaced = 'posterior';
  }
  // ---------- marcos (forâmenes, trompa, carótida petrosa) ----------
  const landmarks: Landmark[] = [];
  const named = (re: RegExp, label: string, est: Vec3) => {
    const p = onSide(re);
    landmarks.push(p.length ? { name: label, p: centroid(p), estimated: false } : { name: label + ' (estimado)', p: est, estimated: true });
  };
  const zSB = Math.max(c[2], airC[2]) + 6; // base do crânio ~ acima da nasofaringe
  const sx = (d: number) => midX + lat * d;
  named(/oval/i, 'Forâmen oval (V3)', [sx(22), airC[1] - 4, zSB]);
  named(/redondo|rotund/i, 'Forâmen redondo (V2)', [sx(15), airC[1] - 24, zSB + 4]);
  named(/eust[áa]qui|tuba auditiva|torus/i, 'Trompa de Eustáquio', [sx(14), airC[1] + 2, airC[2] + 2]);
  named(/carótida petrosa|petrous/i, 'Carótida petrosa', icaC ? [icaC[0] - lat * 6, icaC[1] - 4, zSB + 6] : [sx(20), airC[1] + 14, zSB + 6]);
  named(/estiloide|styloid/i, 'Apófise estiloide', parC ? [parC[0] - lat * 12, parC[1] + 6, parC[2] - 6] : [sx(32), airC[1] + 10, c[2] - 10]);
  const lmDist = (n: string) => {
    const l = landmarks.find((x) => x.name.startsWith(n));
    return l ? round(Math.max(0, Math.min(...tpS.map((q) => dist(q, l.p))) - sp[0] / 2)) : null;
  };
  const distances: SkullBaseReport['distances'] = [
    { name: 'Carótida interna (cervical/petrosa)', mm: dTo(ica) },
    { name: 'Veia jugular interna', mm: dTo(ijv) },
    { name: 'Parótida (lobo profundo)', mm: dTo(parotid) },
    { name: 'Ramo da mandíbula', mm: dTo(ramus) },
    { name: 'Lúmen da nasofaringe/orofaringe', mm: airPts.length ? round(Math.max(0, dAir - maxMm / 2)) : null, note: 'aprox.' },
  ];
  for (const l of landmarks) distances.push({ name: l.name, mm: lmDist(l.name), note: l.estimated ? 'marco estimado' : undefined });
  // ---------- abordagens ----------
  const icaMm = distances[0].mm ?? 99;
  const A: SkullBaseReport['approaches'] = [];
  const add = (name: string, fit: 'preferida' | 'alternativa' | 'não indicada', why: string) => A.push({ name, fit, why });
  const notes: string[] = [];
  if (compartment === 'nasofaringe') {
    add('Endoscópica endonasal (nasofaringectomia)', icaMm > 5 ? 'preferida' : 'alternativa', icaMm > 5 ? `Carótida a ${icaMm} mm: corredor endonasal seguro.` : `Carótida a ${icaMm} mm: expor a carótida paraclival/parafaríngea primeiro.`);
    add('Transpterigoide (alargada)', c[0] !== midX && dxMid > 8 ? 'preferida' : 'alternativa', 'Extensão para a fosseta de Rosenmüller/trompa: remover as apófises pterigoides.');
    add('Transmaxilar (Denker / pré-lacrimal)', dxMid > 15 ? 'alternativa' : 'não indicada', 'Ângulo lateral para a fossa pterigopalatina/infratemporal.');
    add('Maxillary swing / transpalatina', 'alternativa', 'Recidiva grande com envolvimento da carótida: exposição aberta.');
    notes.push('Carcinoma da nasofaringe primário trata-se com (quimio)radioterapia; a cirurgia é para recidiva local/residual.');
  } else if (compartment === 'parafaríngeo pré-estiloide') {
    add('Transcervical (± transparotídea)', maxMm < 60 ? 'preferida' : 'alternativa', 'Maioria dos tumores pré-estiloides (adenoma pleomórfico do lobo profundo): por baixo, com luxação anterior da mandíbula.');
    add('Transparotídea', parC && dTo(parotid)! < 3 ? 'preferida' : 'alternativa', 'Origem no lobo profundo da parótida: dissecar o VII primeiro.');
    add('Transmandibular (mandibulotomia)', maxMm >= 60 || (distances[0].mm ?? 99) < 2 ? 'alternativa' : 'não indicada', 'Tumores grandes, até à base do crânio ou malignos.');
    add('Transoral / TORS', maxMm < 40 && dAir < 15 ? 'alternativa' : 'não indicada', 'Pequeno, medial, benigno: risco de rotura da cápsula.');
    add('Endoscópica transmaxilar/transpterigoide', 'alternativa', 'Componente superior junto à base do crânio.');
  } else if (compartment === 'parafaríngeo pós-estiloide') {
    add('Transcervical', 'preferida', 'Paraganglioma/schwannoma: controlo proximal e distal da carótida no pescoço.');
    add('Transcervical-transmastoide / infratemporal tipo A (Fisch)', 'alternativa', 'Extensão ao forâmen jugular / osso temporal.');
    add('Transmandibular', maxMm > 50 ? 'alternativa' : 'não indicada', 'Exposição da carótida alta até à base.');
    notes.push('Pós-estiloide: carótida deslocada para a frente. Embolização pré-operatória (paraganglioma), teste de oclusão da carótida, avaliar os pares IX–XII.');
  } else {
    add('Endoscópica transpterigoide / pré-lacrimal', dxMid < 35 ? 'preferida' : 'alternativa', 'Fossa pterigopalatina e infratemporal medial: V2 e a. maxilar.');
    add('Transmaxilar (Denker)', 'alternativa', 'Alarga o ângulo lateral da via endonasal.');
    add('Pré-auricular infratemporal (tipo C de Fisch / subtemporal)', dxMid > 30 || maxMm > 40 ? 'preferida' : 'alternativa', 'Fossa infratemporal lateral, extensão à fossa média: osteotomia zigomática/côndilo.');
    add('Transcervical-transmandibular', 'alternativa', 'Componente inferior ao espaço parafaríngeo.');
  }
  if (icaMm <= 1) notes.push('Contacto com a carótida interna: angio-TC/RM, teste de oclusão com balão e plano de revascularização.');
  return { compartment, side, maxMm, volumeMl: round((vox.length * sp[0] * sp[1] * sp[2]) / 1000, 1), centroid: c, distances, landmarks, carotidDisplaced, approaches: A, notes };
}

// ---------------------------------------------------------------- osso temporal (Pittsburgh)
export interface TemporalInput {
  /** extensão (exame + TAC alta resolução + RM) */
  boneErosion: 'nenhuma' | 'parcial' | 'total';
  softTissueMm: number;
  middleEar: boolean;
  mastoid: boolean;
  medialWall: boolean;
  cochlea: boolean;
  petrousApex: boolean;
  carotidCanal: boolean;
  jugularForamen: boolean;
  dura: boolean;
  tmj: boolean;
  parotid: boolean;
  facialParesis: boolean;
  nodes: boolean;
  metastasis?: boolean;
}

export interface TemporalReport {
  t: string;
  n: string;
  stage: string;
  resection: string;
  facialNerve: string;
  addOns: string[];
  reconstruction: string[];
  why: string[];
}

export function pittsburgh(f: TemporalInput): TemporalReport {
  const why: string[] = [];
  let t: string;
  if (f.cochlea || f.petrousApex || f.medialWall || f.carotidCanal || f.jugularForamen || f.dura || f.softTissueMm > 5 || f.facialParesis || f.tmj || f.parotid) {
    t = 'T4';
    const w = [f.cochlea && 'cóclea', f.petrousApex && 'ápex petroso', f.medialWall && 'parede medial do ouvido médio', f.carotidCanal && 'canal carotídeo', f.jugularForamen && 'forâmen jugular', f.dura && 'dura', f.softTissueMm > 5 && `partes moles ${f.softTissueMm} mm (> 5)`, f.facialParesis && 'paresia facial', f.tmj && 'ATM', f.parotid && 'parótida'].filter(Boolean);
    why.push('T4: ' + w.join(', ') + '.');
  } else if (f.boneErosion === 'total' || f.middleEar || f.mastoid) {
    t = 'T3';
    why.push('T3: erosão de toda a espessura do CAE ósseo' + (f.middleEar ? ' / ouvido médio' : '') + (f.mastoid ? ' / mastoide' : '') + ', partes moles ≤ 5 mm.');
  } else if (f.boneErosion === 'parcial' || f.softTissueMm > 0) {
    t = 'T2';
    why.push('T2: erosão óssea parcial do CAE ou partes moles < 5 mm.');
  } else {
    t = 'T1';
    why.push('T1: limitado ao CAE, sem erosão óssea nem partes moles.');
  }
  const n = f.nodes ? 'N1' : 'N0';
  const tn = Number(t[1]);
  const stage = f.metastasis ? 'IV' : f.nodes ? (tn === 1 ? 'III' : 'IV') : ['', 'I', 'II', 'III', 'IV'][tn];
  const resection = tn <= 2 ? 'Ressecção lateral do osso temporal (LTBR): CAE em bloco com a membrana timpânica, preservando o VII e o ouvido interno.'
    : tn === 3 ? 'LTBR alargada ou ressecção subtotal (STBR) se o ouvido médio/mastoide estiver invadido: em bloco até à cápsula ótica.'
      : f.carotidCanal || f.petrousApex ? 'Ressecção total do osso temporal (TTBR) — inclui o ápex petroso; envolvimento da carótida pode ser irressecável.'
        : 'Ressecção subtotal do osso temporal (STBR) com labirintectomia, ± dura, ± ATM/côndilo.';
  const facialNerve = f.facialParesis ? 'Paresia pré-operatória: ressecar o VII (mastoideu ± timpânico) com margens; enxerto de cabo (n. sural / grande auricular) ou transposição hipoglosso-facial; gold weight / tarsorrafia.'
    : tn >= 3 ? 'VII em risco no segmento mastoideu/timpânico: preservar se não envolvido (monitorização); preparar enxerto se a margem o exigir.'
      : 'VII preservado (segmento mastoideu identificado no buraco estilomastoideu).';
  const addOns = [
    tn >= 2 || f.parotid ? 'Parotidectomia (superficial; total se T3–T4 ou parótida invadida).' : 'Parotidectomia superficial a considerar (gânglios intraparotídeos).',
    tn >= 3 || f.nodes ? 'Esvaziamento cervical II–III (± Va) ipsilateral.' : 'Esvaziamento cervical eletivo se T2 de alto grau.',
    f.tmj ? 'Ressecção do côndilo/ATM.' : '',
    f.dura ? 'Ressecção dural com enxerto (fáscia lata).' : '',
    'Radioterapia adjuvante: T3–T4, margens próximas/positivas, perineural ou N+.',
  ].filter(Boolean);
  const reconstruction = tn <= 2 ? ['Enxerto de pele na cavidade / obliteração com músculo temporal; encerramento do CAE em fundo-de-saco.', 'Prótese auditiva de condução óssea (BAHA) mais tarde.']
    : ['Retalho livre (ALT ou antebraço radial) ou retalho de temporal/supraclavicular para obliterar a cavidade e cobrir dura/carótida.', 'Retalho de grande peitoral/trapézio se não houver vasos recetores.', 'Reanimação facial (estática/dinâmica) e proteção ocular.'];
  return { t, n, stage, resection, facialNerve, addOns, reconstruction, why };
}
