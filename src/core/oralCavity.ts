/**
 * Cavidade oral: subsítio, profundidade de invasão (DOI) estimada pela TAC/RM, T sugerido (TNM 8),
 * relação com a mandíbula (erosão cortical / invasão medular) e escolha entre mandibulectomia
 * marginal e segmentar, com o comprimento previsto do segmento para o plano da fíbula.
 *
 * DOI: distância da superfície da mucosa normal adjacente (plano ajustado à interface ar–mucosa num
 * anel à volta do tumor) ao ponto mais profundo do tumor. A parte exofítica não conta. É uma
 * ESTIMATIVA radiológica: a DOI patológica manda (a TAC sobrestima tumores pequenos e inflamação).
 */
import { LABEL_AIR, LABEL_BONE, LABEL_NONE } from './labels';
import { chamferDistance } from './segmentation';
import { centroid, idsMatching, minDistance, posOf, round, tumorGroups, voxelsOf, type RegionInput } from './hnCommon';
import type { Vec3 } from './volume';

export type OralSubsite = 'língua (2/3 anteriores)' | 'pavimento da boca' | 'gengiva/rebordo inferior' | 'gengiva/rebordo superior' | 'mucosa jugal' | 'palato duro' | 'trígono retromolar';

export interface OralReport {
  subsite: OralSubsite;
  side: 'direito' | 'esquerdo' | 'mediano';
  crossesMidline: boolean;
  maxMm: number;
  volumeMl: number;
  /** DOI estimada (mm), espessura total e componente exofítico */
  doiMm: number | null;
  thicknessMm: number;
  exophyticMm: number;
  doiSource: string;
  /** relação com a mandíbula */
  mandible: null | {
    distMm: number;
    /** profundidade do tumor dentro do osso (mm) */
    boneInvasionMm: number;
    pattern: 'sem contacto' | 'contacto (periósteo)' | 'erosão cortical' | 'invasão medular';
    heightMm: number;
    residualMm: number | null;
    resection: 'nenhuma' | 'marginal' | 'segmentar';
    segmentMm: number | null;
    crossesSymphysis: boolean;
    fibulaSegments: number | null;
    reasons: string[];
  };
  t: { t: string; why: string[]; uncertain: string[] };
  margins: string[];
  notes: string[];
}

export function oralCavityAnalysis(inp: RegionInput, o: { priorRT?: boolean; doiOverrideMm?: number | null } = {}): OralReport {
  const { vol, labels, structs, names, midX } = inp;
  const g = vol;
  const [nx, ny, nz] = g.dims, sp = g.spacing, sl = nx * ny;
  const vx = sp[0] * sp[1] * sp[2];
  const notes: string[] = [];
  const mand = voxelsOf(structs, idsMatching(names, /^mandíbula|mandible/i));
  const mandPts = mand.filter((_, q) => q % 3 === 0).map((i) => posOf(g, i));
  // região oral: tumores acima do hioide e à frente da coluna/orofaringe, dentro do arco mandibular
  const hyo = voxelsOf(structs, idsMatching(names, /hioide|hyoid/i)).map((i) => posOf(g, i));
  const hyoidZ = hyo.length ? centroid(hyo)[2] : -Infinity;
  const yBack = mandPts.length ? Math.max(...mandPts.map((p) => p[1])) - 8 : Infinity;
  const yFront = mandPts.length ? Math.min(...mandPts.map((p) => p[1])) : -88;
  // dentro do arco (à frente) ou lateral junto ao ramo (trígono retromolar / jugal); o espaço parafaríngeo fica de fora
  const groups = tumorGroups(g, structs, names).filter((t) => t.c[2] > hyoidZ + 8 && t.c[2] < hyoidZ + 75 && t.c[1] < yBack && (t.c[1] < yFront + 50 || Math.abs(t.c[0] - midX) > 30));
  const vox = groups.flatMap((t) => t.vox);
  if (vox.length < 5) throw new Error('Não há estrutura «Tumor» na cavidade oral (acima do hioide, dentro do arco da mandíbula).');
  const tp = vox.map((i) => posOf(g, i));
  const c = centroid(tp);
  const xs = tp.map((p) => p[0] - midX);
  const crossesMidline = Math.min(...xs) < -3 && Math.max(...xs) > 3;
  const side: OralReport['side'] = Math.abs(c[0] - midX) < 5 ? 'mediano' : c[0] < midX ? 'direito' : 'esquerdo';
  let maxMm = 0;
  const st = Math.max(1, Math.floor(tp.length / 300));
  for (let a = 0; a < tp.length; a += st) for (let b = a + st; b < tp.length; b += st) maxMm = Math.max(maxMm, Math.hypot(tp[a][0] - tp[b][0], tp[a][1] - tp[b][1], tp[a][2] - tp[b][2]));
  maxMm = round(maxMm + sp[0]);

  // ---------- relação com o osso ----------
  const tumorSet = new Set(vox);
  let boneInvasionMm = 0, distMm = Infinity;
  const bone = new Uint8Array(labels.length);
  let i0 = nx, i1 = 0, j0 = ny, j1 = 0, k0 = nz, k1 = 0;
  for (const i of vox) {
    const ii = i % nx, jj = Math.floor(i / nx) % ny, kk = Math.floor(i / sl);
    i0 = Math.min(i0, ii); i1 = Math.max(i1, ii); j0 = Math.min(j0, jj); j1 = Math.max(j1, jj); k0 = Math.min(k0, kk); k1 = Math.max(k1, kk);
  }
  const pad = Math.ceil(25 / sp[0]);
  i0 = Math.max(0, i0 - pad); i1 = Math.min(nx - 1, i1 + pad); j0 = Math.max(0, j0 - pad); j1 = Math.min(ny - 1, j1 + pad); k0 = Math.max(0, k0 - pad); k1 = Math.min(nz - 1, k1 + pad);
  const mandSet = new Set(mand);
  const isMand = (id: number) => (mand.length ? mandSet.has(id) : labels[id] === LABEL_BONE);
  // envelope ósseo: mandíbula + tumor sobre osso (rótulo de osso na segmentação)
  const cx = i1 - i0 + 1, cy = j1 - j0 + 1, cz = k1 - k0 + 1;
  const outside = new Uint8Array(cx * cy * cz);
  const loc = (id: number) => {
    const ii = id % nx, jj = Math.floor(id / nx) % ny, kk = Math.floor(id / sl);
    return ii - i0 + cx * (jj - j0 + cy * (kk - k0));
  };
  for (let kk = k0; kk <= k1; kk++) for (let jj = j0; jj <= j1; jj++) for (let ii = i0; ii <= i1; ii++) {
    const id = ii + nx * (jj + ny * kk);
    const inBone = isMand(id) || (tumorSet.has(id) && labels[id] === LABEL_BONE);
    if (!inBone) outside[ii - i0 + cx * (jj - j0 + cy * (kk - k0))] = 1;
    if (isMand(id)) bone[id] = 1;
  }
  const dOut = chamferDistance(outside, [cx, cy, cz], sp, 32);
  // distância tumor → osso
  const boneSeed = new Uint8Array(cx * cy * cz);
  for (let kk = k0; kk <= k1; kk++) for (let jj = j0; jj <= j1; jj++) for (let ii = i0; ii <= i1; ii++) {
    const id = ii + nx * (jj + ny * kk);
    if (isMand(id)) boneSeed[ii - i0 + cx * (jj - j0 + cy * (kk - k0))] = 1;
  }
  let mandible: OralReport['mandible'] = null;
  if (mand.length || boneSeed.some((x) => x)) {
    const dB = chamferDistance(boneSeed, [cx, cy, cz], sp, 42);
    for (const id of vox) distMm = Math.min(distMm, dB[loc(id)]);
    // invasão: voxels do tumor com densidade óssea encostados à mandíbula (não a outro osso)
    for (const id of vox) if (labels[id] === LABEL_BONE && dB[loc(id)] <= 2 * sp[0] + 0.01) boneInvasionMm = Math.max(boneInvasionMm, dOut[loc(id)]);
    if (boneInvasionMm > 0) distMm = 0;
    // altura da mandíbula na coluna do tumor (perto do ponto de contacto)
    // altura da mandíbula na coluna do ponto ósseo mais próximo do tumor
    const md = minDistance(tp.filter((_, q) => q % 2 === 0), mandPts, 60);
    const near = md ? mandPts.filter((p) => Math.abs(p[0] - md.pb[0]) < 3 && Math.abs(p[1] - md.pb[1]) < 3) : [];
    const heightMm = near.length ? round(Math.max(...near.map((p) => p[2])) - Math.min(...near.map((p) => p[2])) + sp[2]) : 0;
    const pattern: NonNullable<OralReport['mandible']>['pattern'] = boneInvasionMm > 3 ? 'invasão medular' : boneInvasionMm > 0 ? 'erosão cortical' : distMm <= 2 ? 'contacto (periósteo)' : 'sem contacto';
    const reasons: string[] = [];
    let resection: 'nenhuma' | 'marginal' | 'segmentar' = 'nenhuma';
    // osso que fica abaixo do corte: altura − (invasão + 5 mm de margem óssea); sem invasão, corte 5 mm abaixo do rebordo
    const residual = heightMm ? round(heightMm - boneInvasionMm - 5) : null;
    if (pattern === 'invasão medular') {
      resection = 'segmentar';
      reasons.push(`Tumor ${round(boneInvasionMm)} mm dentro do osso (além da cortical): invasão medular provável.`);
    } else if (pattern === 'erosão cortical' || pattern === 'contacto (periósteo)' || distMm < 10) {
      if (o.priorRT) {
        resection = 'segmentar';
        reasons.push('Mandíbula irradiada: a marginal tem risco alto de fratura/osteorradionecrose.');
      } else if (residual !== null && residual < 10) {
        resection = 'segmentar';
        reasons.push(`Altura óssea que restaria (${residual} mm) < 10 mm.`);
      } else {
        resection = 'marginal';
        reasons.push(pattern === 'erosão cortical' ? 'Erosão cortical superficial: marginal com 1 cm de margem, se confirmado na janela óssea.' : `Tumor a ${round(distMm)} mm do osso: marginal para margem profunda.`);
      }
    } else reasons.push(`Tumor a ${round(distMm)} mm da mandíbula: não é preciso ressecar osso.`);
    if (heightMm && heightMm < 20 && distMm < 10) reasons.push(`Mandíbula baixa (${heightMm} mm, atrófica/edêntula): favorece a segmentar.`);
    // segmento e fíbula
    let segmentMm: number | null = null, fib: number | null = null;
    const contact = mandPts.filter((p) => tp.some((q) => Math.abs(q[0] - p[0]) < 4 && Math.abs(q[1] - p[1]) < 12));
    const crossesSym = contact.some((p) => p[0] < midX - 3) && contact.some((p) => p[0] > midX + 3);
    if (resection === 'segmentar') {
      const ext = contact.length ? contact : tp;
      let chord = 0;
      for (let a = 0; a < ext.length; a += Math.max(1, Math.floor(ext.length / 150)))
        for (let b = a + 1; b < ext.length; b += Math.max(1, Math.floor(ext.length / 150))) chord = Math.max(chord, Math.hypot(ext[a][0] - ext[b][0], ext[a][1] - ext[b][1]));
      segmentMm = round(chord + 2 * 15, 0);
      fib = crossesSym ? (segmentMm > 90 ? 3 : 2) : segmentMm > 70 ? 2 : 1;
      reasons.push(`Segmento previsto ≈ ${segmentMm} mm (tumor + 15 mm de cada lado) → fíbula com ${fib} segmento(s)${crossesSym ? ' (atravessa a sínfise)' : ''}.`);
    }
    mandible = { distMm: round(distMm), boneInvasionMm: round(boneInvasionMm), pattern, heightMm, residualMm: residual, resection, segmentMm, crossesSymphysis: crossesSym, fibulaSegments: fib, reasons };
  } else notes.push('Mandíbula não segmentada: relação óssea não avaliada (IA «Ossos e vasos do pescoço»).');

  // ---------- DOI ----------
  // interface ar–tecido num anel de 4–15 mm à volta do tumor (mucosa normal adjacente)
  const ring: Vec3[] = [];
  let airDir: Vec3 = [0, 0, 0];
  const tSeed = new Uint8Array(cx * cy * cz);
  for (const id of vox) tSeed[loc(id)] = 1;
  const dT = chamferDistance(tSeed, [cx, cy, cz], sp, 22);
  const isAir = (id: number) => labels[id] === LABEL_AIR || labels[id] === LABEL_NONE;
  const steps: [number, Vec3][] = [[1, [1, 0, 0]], [-1, [-1, 0, 0]], [nx, [0, 1, 0]], [-nx, [0, -1, 0]], [sl, [0, 0, 1]], [-sl, [0, 0, -1]]];
  for (let kk = k0 + 1; kk < k1; kk++) for (let jj = j0 + 1; jj < j1; jj++) for (let ii = i0 + 1; ii < i1; ii++) {
    const id = ii + nx * (jj + ny * kk);
    if (isAir(id) || tumorSet.has(id) || isMand(id) || labels[id] === LABEL_BONE) continue;
    const d = dT[ii - i0 + cx * (jj - j0 + cy * (kk - k0))];
    if (d < 3 || d > 10) continue;
    let a: Vec3 = [0, 0, 0];
    for (const [o, v] of steps) if (isAir(id + o)) a = [a[0] + v[0], a[1] + v[1], a[2] + v[2]];
    if (!a[0] && !a[1] && !a[2]) continue;
    const p = posOf(g, id);
    // a mucosa de referência está do mesmo lado do ar que o tumor (exclui a parede oposta da boca)
    if (a[0] * (c[0] - p[0]) + a[1] * (c[1] - p[1]) + a[2] * (c[2] - p[2]) >= 0) continue;
    ring.push(p);
    airDir = [airDir[0] + a[0], airDir[1] + a[1], airDir[2] + a[2]];
  }
  // espessura: maior distância do tumor à sua superfície × 2 (aprox.)
  const inside = new Uint8Array(cx * cy * cz).fill(1);
  for (const id of vox) inside[loc(id)] = 0;
  const dIn = chamferDistance(inside, [cx, cy, cz], sp, 40);
  let thick = 0;
  for (const id of vox) thick = Math.max(thick, dIn[loc(id)]);
  const thicknessMm = round(2 * thick + sp[0]);
  let doiMm: number | null = null, exophyticMm = 0, doiSource = '';
  if (o.doiOverrideMm !== undefined && o.doiOverrideMm !== null) {
    doiMm = o.doiOverrideMm;
    doiSource = 'indicada (RM/ecografia/biópsia)';
  } else if (ring.length >= 20) {
    // plano por mínimos quadrados (PCA): normal = eixo de menor variância, orientada para o tecido
    const rc = centroid(ring);
    const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const p of ring) {
      const d = [p[0] - rc[0], p[1] - rc[1], p[2] - rc[2]];
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[a * 3 + b] += d[a] * d[b];
    }
    const n = smallestEigen(M);
    const sd = (p: Vec3) => (p[0] - rc[0]) * n[0] + (p[1] - rc[1]) * n[1] + (p[2] - rc[2]) * n[2];
    // profundidade = sentido oposto ao ar
    const s = n[0] * airDir[0] + n[1] * airDir[1] + n[2] * airDir[2] > 0 ? -1 : 1;
    let deep = 0, exo = 0;
    for (const p of tp) {
      const d = s * sd(p);
      deep = Math.max(deep, d);
      exo = Math.max(exo, -d);
    }
    doiMm = round(Math.max(0, deep));
    exophyticMm = round(Math.max(0, exo));
    doiSource = `plano da mucosa adjacente (${ring.length} pontos)`;
  } else {
    doiMm = round(thicknessMm * 0.8);
    doiSource = 'sem ar junto à mucosa (boca fechada?): ≈ 80 % da espessura — confirmar na RM/ecografia intraoral';
    notes.push('A boca fechada encosta as mucosas: peça uma TAC com a boca aberta (rolo/«puffed cheek») ou use a DOI da RM.');
  }

  // ---------- subsítio ----------
  let subsite: OralSubsite;
  const mandTop = (x: number) => {
    const col = mandPts.filter((p) => Math.abs(p[0] - x) < 5);
    return col.length ? Math.max(...col.map((p) => p[2])) : -Infinity;
  };
  const yMandFront = mandPts.length ? Math.min(...mandPts.filter((p) => Math.abs(p[0] - c[0]) < 8).map((p) => p[1]), Infinity) : -Infinity;
  const yMandBack = mandPts.length ? Math.max(...mandPts.map((p) => p[1])) : Infinity;
  const latDx = Math.abs(c[0] - midX);
  const airAbove = (() => {
    let n = 0;
    for (const p of tp) {
      const id = indexAt(g, [p[0], p[1], p[2] + 2 * sp[2]]);
      if (id >= 0 && isAir(id)) n++;
    }
    return n;
  })();
  const airBelow = (() => {
    let n = 0;
    for (const p of tp) {
      const id = indexAt(g, [p[0], p[1], p[2] - 2 * sp[2]]);
      if (id >= 0 && isAir(id)) n++;
    }
    return n;
  })();
  if (mandible && mandible.distMm <= 3 && c[2] > mandTop(c[0]) - 15) subsite = c[1] > yMandBack - 18 ? 'trígono retromolar' : 'gengiva/rebordo inferior';
  else if (airBelow > airAbove && airBelow > 3) subsite = latDx < 20 ? 'palato duro' : 'gengiva/rebordo superior';
  else if (latDx > 30 && c[1] < yMandFront + 30) subsite = 'mucosa jugal';
  else if (c[2] < mandTop(c[0]) - 4 && Math.abs(c[1] - yMandFront) < 28) subsite = 'pavimento da boca';
  else subsite = 'língua (2/3 anteriores)';

  // ---------- T (TNM 8) ----------
  const why: string[] = [], uncertain: string[] = [];
  const doi = doiMm ?? 0;
  let t: string;
  if (mandible && mandible.pattern === 'invasão medular') {
    t = 'T4a';
    why.push('Invasão do osso da mandíbula (além da cortical).');
  } else if (mandible && mandible.pattern === 'erosão cortical' && !subsite.startsWith('gengiva')) {
    t = 'T4a';
    why.push('Erosão cortical da mandíbula.');
  } else if (maxMm > 40 || doi > 10) {
    t = 'T3';
    why.push(maxMm > 40 ? `Maior dimensão ${maxMm} mm (> 4 cm).` : `DOI ${doi} mm (> 10 mm).`);
  } else if (maxMm > 20 || doi > 5) {
    t = 'T2';
    why.push(maxMm > 20 ? `Maior dimensão ${maxMm} mm (2–4 cm), DOI ${doi} mm.` : `DOI ${doi} mm (5–10 mm) com ≤ 2 cm.`);
  } else {
    t = 'T1';
    why.push(`≤ 2 cm (${maxMm} mm) e DOI ≤ 5 mm (${doi} mm).`);
  }
  if (mandible && mandible.pattern === 'erosão cortical' && subsite.startsWith('gengiva')) uncertain.push('Erosão superficial do alvéolo por tumor gengival NÃO basta para T4a — confirmar invasão cortical franca.');
  if (doiSource.startsWith('sem ar')) uncertain.push('DOI aproximada sem referência da mucosa.');
  if (Math.abs(doi - 5) < 1.5 || Math.abs(doi - 10) < 1.5) uncertain.push(`DOI perto de um limiar (${doi} mm): o T pode mudar com a DOI patológica.`);
  uncertain.push('Pele da face, seio maxilar, espaço mastigador, apófises pterigoides e base do crânio avaliam-se no exame clínico/RM (T4a/T4b).');

  const margins = [
    'Margem macroscópica de 1–1,5 cm em profundidade e na mucosa (alvo de margem histológica ≥ 5 mm).',
    doi > 4 || t !== 'T1' ? 'DOI > 4 mm: esvaziamento cervical eletivo (níveis I–III) indicado mesmo em cN0.' : 'DOI ≤ 4 mm em cN0: esvaziamento eletivo ou vigilância/gânglio sentinela, conforme o centro.',
  ];
  if (subsite === 'língua (2/3 anteriores)' && crossesMidline) margins.push('Atravessa a linha média da língua: esvaziamento bilateral e reconstrução para preservar a mobilidade.');
  if (subsite === 'pavimento da boca' && latDx < 10) margins.push('Pavimento anterior/linha média: esvaziamento bilateral; atenção aos canais de Wharton.');
  return {
    subsite, side, crossesMidline, maxMm, volumeMl: round((vox.length * vx) / 1000, 1),
    doiMm, thicknessMm, exophyticMm, doiSource, mandible, t: { t, why, uncertain }, margins, notes,
  };
}

function indexAt(g: RegionInput['vol'], p: Vec3): number {
  const [nx, ny, nz] = g.dims;
  const i = Math.round((p[0] - g.origin[0]) / g.spacing[0]), j = Math.round((p[1] - g.origin[1]) / g.spacing[1]), k = Math.round((p[2] - g.origin[2]) / g.spacing[2]);
  if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return -1;
  return i + nx * (j + ny * k);
}

/** Vetor próprio do menor valor próprio de uma matriz simétrica 3×3 (iteração inversa simples). */
function smallestEigen(M: number[]): Vec3 {
  // potência sobre (tr·I − M): o maior valor próprio desta corresponde ao menor de M
  const tr = M[0] + M[4] + M[8];
  const A = M.map((v, i) => (i % 4 === 0 ? tr - v : -v));
  let v: Vec3 = [0.3, 0.5, 0.8];
  for (let it = 0; it < 60; it++) {
    const w: Vec3 = [A[0] * v[0] + A[1] * v[1] + A[2] * v[2], A[3] * v[0] + A[4] * v[1] + A[5] * v[2], A[6] * v[0] + A[7] * v[1] + A[8] * v[2]];
    const L = Math.hypot(...w) || 1;
    v = [w[0] / L, w[1] / L, w[2] / L];
  }
  return v;
}
