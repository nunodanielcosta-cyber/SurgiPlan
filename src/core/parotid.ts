/**
 * Parótida: plano ESTIMADO do nervo facial (lateral à veia retromandibular), lobos superficial e
 * profundo, relação do tumor com o plano, extensão ao lobo profundo/espaço parafaríngeo e
 * sugestão de parotidectomia (superficial / total / abordagem parafaríngea).
 *
 * O nervo facial não se vê na TAC: o plano passa lateral à veia retromandibular (segmentada, se
 * existir uma estrutura «veia retromandibular»; senão estimada logo atrás do ramo da mandíbula).
 */
import { LABEL_BONE } from './labels';
import { centroid, idsMatching, posOf, round, tumorGroups, voxelsOf, type RegionInput } from './hnCommon';
import type { Vec3 } from './volume';

export type Side = 'direita' | 'esquerda';

export interface ParotidReport {
  side: Side;
  glandMl: number;
  superficialMl: number;
  deepMl: number;
  rmvSource: 'estrutura' | 'estimada (atrás do ramo)' | 'sem ramo — plano a meio da glândula';
  tumor: null | {
    volumeMl: number;
    maxMm: number;
    /** % do tumor medial ao plano do nervo (lobo profundo) */
    deepPct: number;
    /** % medial ao ramo da mandíbula (espaço parafaríngeo / túnel estilomandibular) */
    parapharyngealPct: number;
    /** distância do tumor ao plano: > 0 tumor só lateral (folga), < 0 atravessa (profundidade medial) */
    planeMm: number;
    location: 'lobo superficial' | 'lobo profundo' | 'superficial e profundo' | 'parafaríngeo';
    /** distância ao trajeto do nervo facial segmentado/estimado, se existir */
    nerveMm: number | null;
    /** distância à pele (mm) */
    skinMm: number | null;
  };
  surgery: string;
  nerveRisk: 'baixo' | 'moderado' | 'alto';
  reasons: string[];
  /** x do plano por corte (para desenhar), mm */
  plane: { z: number; x: number; yMin: number; yMax: number }[];
  superficialVoxels: number[];
  deepVoxels: number[];
  notes: string[];
}

const PAROTID = /parótida|parotid/i;

export function parotidAnalysis(inp: RegionInput, sideIn?: Side): ParotidReport {
  const { vol, labels, structs, names, midX } = inp;
  const g = vol;
  const [nx, ny, nz] = g.dims, sp = g.spacing, o = g.origin, sl = nx * ny;
  const vx = sp[0] * sp[1] * sp[2];
  const notes: string[] = [];
  const groupsAll = tumorGroups(g, structs, names, /tumor|neoplasia|lesão|nódulo/i);
  // lado: o da parótida mais próxima do tumor, ou o pedido
  const glands = { direita: [] as number[], esquerda: [] as number[] };
  for (const [id, n] of names) {
    if (!PAROTID.test(n)) continue;
    const v = voxelsOf(structs, new Set([id]));
    if (!v.length) continue;
    const c = centroid(v.slice(0, 2000).map((i) => posOf(g, i)));
    (c[0] < midX ? glands.direita : glands.esquerda).push(...v);
  }
  // tumores junto a uma parótida (centroide a ≤ 15 mm da caixa da glândula)
  const boxOf = (v: number[]) => {
    const ps = v.filter((_, q) => q % 7 === 0).map((i) => posOf(g, i));
    return [0, 1, 2].map((a) => [Math.min(...ps.map((p) => p[a])) - 15, Math.max(...ps.map((p) => p[a])) + 15]);
  };
  const near = (box: number[][] | null) => (box ? groupsAll.filter((t) => t.c.every((v, a) => v >= box[a][0] && v <= box[a][1])) : []);
  const nearBySide = {
    direita: near(glands.direita.length ? boxOf(glands.direita) : null),
    esquerda: near(glands.esquerda.length ? boxOf(glands.esquerda) : null),
  };
  let side: Side = sideIn ?? 'direita';
  if (!sideIn) {
    if (nearBySide.direita.length || nearBySide.esquerda.length) side = nearBySide.esquerda.length > nearBySide.direita.length ? 'esquerda' : 'direita';
    else side = glands.direita.length >= glands.esquerda.length ? 'direita' : 'esquerda';
  }
  const tumorAll = nearBySide[side].flatMap((t) => t.vox);
  const gland = glands[side];
  if (gland.length < 50) throw new Error(`Falta a estrutura «Glândula parótida ${side === 'direita' ? 'dta.' : 'esq.'}» (IA «Glândulas e cavidades» ou pincel).`);
  const lat = side === 'direita' ? -1 : 1;
  const onSide = (x: number) => (lat < 0 ? x < midX : x >= midX);
  const gPts = gland.map((i) => posOf(g, i));
  const bb = [0, 1, 2].map((a) => [Math.min(...gPts.map((p) => p[a])) - 15, Math.max(...gPts.map((p) => p[a])) + 15]);
  // só o tumor na região da parótida (não um tumor de outra localização do mesmo lado)
  const tumor = tumorAll.filter((i) => {
    const p = posOf(g, i);
    return onSide(p[0]) && p.every((v, a) => v >= bb[a][0] && v <= bb[a][1]);
  });
  const kOf = (i: number) => Math.floor(i / sl);
  const kTop = Math.max(...gland.map(kOf)), kBot = Math.min(...gland.map(kOf));
  const yMinG = Math.min(...gPts.map((p) => p[1])), yMaxG = Math.max(...gPts.map((p) => p[1]));
  const xLatG = lat < 0 ? Math.min(...gPts.map((p) => p[0])) : Math.max(...gPts.map((p) => p[0]));

  // ---------- veia retromandibular / ramo por corte ----------
  const rmvIds = idsMatching(names, /retromandibular/i);
  const rmv = voxelsOf(structs, rmvIds).filter((i) => onSide(posOf(g, i)[0]));
  const mandIds = idsMatching(names, /mandíbula|mandible/i);
  const ramus = new Map<number, { latX: number; medX: number; postY: number }>();
  const rmvX = new Map<number, { x: number; n: number }>();
  for (const i of rmv) {
    const k = kOf(i), p = posOf(g, i);
    const e = rmvX.get(k) ?? { x: 0, n: 0 };
    e.x += p[0];
    e.n++;
    rmvX.set(k, e);
  }
  for (let k = kBot - 4; k <= kTop + 4; k++) {
    if (k < 0 || k >= nz) continue;
    let latX = -Infinity * lat, medX = Infinity * lat, postY = -Infinity, n = 0;
    for (let j = 0; j < ny; j++) {
      const y = o[1] + j * sp[1];
      if (y < yMinG - 15 || y > yMaxG) continue;
      for (let i = 0; i < nx; i++) {
        const x = o[0] + i * sp[0];
        if (!onSide(x) || Math.abs(x - midX) < 25) continue;
        const id = k * sl + i + nx * j;
        const isMand = structs && mandIds.size ? mandIds.has(structs[id]) : labels[id] === LABEL_BONE;
        if (!isMand) continue;
        // ramo: osso lateral (fora da base do crânio/coluna): exige |dx| > 35 mm
        if (Math.abs(x - midX) < 35) continue;
        n++;
        if (lat * x > lat * latX) latX = x;
        if (lat * x < lat * medX) medX = x;
        postY = Math.max(postY, y);
      }
    }
    if (n >= 4) ramus.set(k, { latX, medX, postY });
  }
  let rmvSource: ParotidReport['rmvSource'] = rmv.length ? 'estrutura' : ramus.size ? 'estimada (atrás do ramo)' : 'sem ramo — plano a meio da glândula';
  if (rmvSource === 'sem ramo — plano a meio da glândula') notes.push('Ramo da mandíbula não encontrado: o plano do nervo foi colocado a meio da espessura da glândula.');
  // x do plano do nervo por corte
  const planeX = new Float64Array(nz).fill(NaN);
  const medialG = (k: number) => {
    const xs = gPts.filter((p) => Math.round((p[2] - o[2]) / sp[2]) === k).map((p) => p[0]);
    return xs.length ? { lat: lat < 0 ? Math.min(...xs) : Math.max(...xs), med: lat < 0 ? Math.max(...xs) : Math.min(...xs) } : null;
  };
  for (let k = kBot; k <= kTop; k++) {
    let xv: number | undefined;
    const r = rmvX.get(k);
    if (r) xv = r.x / r.n;
    else if (ramus.has(k)) xv = ramus.get(k)!.latX - lat * 3; // veia logo atrás do ramo, ~3 mm por dentro da cortical lateral
    if (xv !== undefined) planeX[k] = xv + lat * 2; // nervo lateral à veia
  }
  // preenche cortes sem referência (acima/abaixo do ramo) com o vizinho válido; senão meio da glândula
  const valid = [...planeX.keys()].filter((k) => Number.isFinite(planeX[k]));
  for (let k = kBot; k <= kTop; k++) {
    if (Number.isFinite(planeX[k])) continue;
    if (valid.length) {
      const near = valid.reduce((a, b) => (Math.abs(b - k) < Math.abs(a - k) ? b : a));
      planeX[k] = planeX[near];
    } else {
      const m = medialG(k);
      planeX[k] = m ? (m.lat + m.med) / 2 : xLatG - lat * 10;
    }
  }
  const lateralOf = (p: Vec3) => {
    const k = Math.max(kBot, Math.min(kTop, Math.round((p[2] - o[2]) / sp[2])));
    return lat * (p[0] - planeX[k]); // > 0 lateral (superficial)
  };
  const superficialVoxels: number[] = [], deepVoxels: number[] = [];
  for (let q = 0; q < gland.length; q++) (lateralOf(gPts[q]) > 0 ? superficialVoxels : deepVoxels).push(gland[q]);
  const plane: ParotidReport['plane'] = [];
  for (let k = kBot; k <= kTop; k++) {
    const ys = gPts.filter((p) => Math.round((p[2] - o[2]) / sp[2]) === k).map((p) => p[1]);
    if (ys.length) plane.push({ z: round(o[2] + k * sp[2]), x: round(planeX[k]), yMin: Math.min(...ys), yMax: Math.max(...ys) });
  }

  // ---------- tumor ----------
  let tumorInfo: ParotidReport['tumor'] = null;
  const reasons: string[] = [];
  let surgery = `Sem tumor marcado junto à parótida ${side === 'direita' ? 'direita' : 'esquerda'}: indique a estrutura «Tumor».`;
  let nerveRisk: ParotidReport['nerveRisk'] = 'baixo';
  if (tumor.length) {
    const tp = tumor.map((i) => posOf(g, i));
    let deep = 0, para = 0, minLat = Infinity, maxMed = 0;
    for (const p of tp) {
      const l = lateralOf(p);
      if (l <= 0) deep++;
      minLat = Math.min(minLat, l);
      maxMed = Math.max(maxMed, -l);
      const k = Math.round((p[2] - o[2]) / sp[2]);
      const r = ramus.get(k);
      if (r && lat * p[0] < lat * r.medX - 2) para++;
    }
    const deepPct = round((100 * deep) / tp.length, 0), paraPct = round((100 * para) / tp.length, 0);
    const planeMm = deep ? -round(maxMed) : round(minLat);
    let maxMm = 0;
    const step = Math.max(1, Math.floor(tp.length / 300));
    for (let a = 0; a < tp.length; a += step) for (let b = a + step; b < tp.length; b += step) maxMm = Math.max(maxMm, Math.hypot(tp[a][0] - tp[b][0], tp[a][1] - tp[b][1], tp[a][2] - tp[b][2]));
    maxMm = round(maxMm + sp[0]);
    const location: NonNullable<ParotidReport['tumor']>['location'] = paraPct >= 10 ? 'parafaríngeo' : deepPct >= 95 ? 'lobo profundo' : deepPct > 0 ? 'superficial e profundo' : 'lobo superficial';
    // nervo segmentado/estimado
    const nerveIds = idsMatching(names, /facial/i);
    const nerve = voxelsOf(structs, nerveIds).map((i) => posOf(g, i)).filter((p) => onSide(p[0]));
    let nerveMm: number | null = null;
    if (nerve.length) {
      nerveMm = Infinity;
      for (const p of tp) for (let q = 0; q < nerve.length; q += 2) nerveMm = Math.min(nerveMm, Math.hypot(p[0] - nerve[q][0], p[1] - nerve[q][1], p[2] - nerve[q][2]));
      nerveMm = round(nerveMm);
    }
    // pele: primeiro voxel exterior lateral
    let skinMm: number | null = null;
    for (const p of tp) {
      const j = Math.round((p[1] - o[1]) / sp[1]), k = Math.round((p[2] - o[2]) / sp[2]);
      for (let i = Math.round((p[0] - o[0]) / sp[0]), s = 0; i >= 0 && i < nx; i += lat, s++) {
        if (labels[k * sl + i + nx * j] === 0) {
          const d = s * sp[0];
          skinMm = skinMm === null ? d : Math.min(skinMm, d);
          break;
        }
      }
    }
    tumorInfo = { volumeMl: round((tp.length * vx) / 1000, 1), maxMm, deepPct, parapharyngealPct: paraPct, planeMm, location, nerveMm, skinMm: skinMm === null ? null : round(skinMm) };
    // ---------- sugestão ----------
    if (location === 'parafaríngeo') {
      surgery = 'Excisão com abordagem transcervical-transparotídea (± mandibulotomia se volumoso/maligno no espaço parafaríngeo alto), com identificação do nervo facial';
      reasons.push(`${paraPct} % do tumor medial ao ramo da mandíbula (túnel estilomandibular/espaço parafaríngeo pré-estiloide).`);
      nerveRisk = 'alto';
    } else if (location === 'lobo profundo' || location === 'superficial e profundo') {
      surgery = 'Parotidectomia total com preservação do nervo facial (dissecção dos ramos e luxação do lobo profundo)';
      reasons.push(`${deepPct} % do tumor medial ao plano estimado do nervo.`);
      nerveRisk = 'alto';
    } else if (planeMm < 5) {
      surgery = 'Parotidectomia superficial com identificação do tronco do nervo (tumor junto ao plano do nervo)';
      reasons.push(`Lobo superficial, a ${planeMm} mm do plano do nervo.`);
      nerveRisk = 'moderado';
    } else {
      surgery = maxMm <= 30 ? 'Parotidectomia superficial parcial (ou dissecção extracapsular se benigno, móvel e ≤ 3 cm)' : 'Parotidectomia superficial';
      reasons.push(`Lobo superficial, ${planeMm} mm lateral ao plano do nervo.`);
    }
    if (tumorInfo.skinMm !== null && tumorInfo.skinMm < 2) reasons.push('Tumor em contacto com a pele: considerar exérese cutânea em bloco.');
    if (nerveMm !== null && nerveMm < 2) {
      nerveRisk = 'alto';
      reasons.push(`Tumor a ${nerveMm} mm do trajeto do nervo facial (estrutura).`);
    }
    reasons.push('Neuromonitorização do nervo facial recomendada; se maligno, confirmar tipo histológico (citologia/biópsia) antes de decidir sacrificar ramos.');
  }
  return {
    side, glandMl: round((gland.length * vx) / 1000, 1), superficialMl: round((superficialVoxels.length * vx) / 1000, 1), deepMl: round((deepVoxels.length * vx) / 1000, 1),
    rmvSource, tumor: tumorInfo, surgery, nerveRisk, reasons, plane, superficialVoxels, deepVoxels, notes,
  };
}

/** Voxels de uma "folha" fina no plano do nervo (para ver em 3D). */
export function planeSheetVoxels(g: RegionInput['vol'], r: ParotidReport, thicknessMm = 1.2): number[] {
  const [nx, ny] = g.dims, sp = g.spacing, o = g.origin;
  const out: number[] = [];
  for (const s of r.plane) {
    const k = Math.round((s.z - o[2]) / sp[2]);
    for (let j = Math.floor((s.yMin - o[1]) / sp[1]); j <= Math.ceil((s.yMax - o[1]) / sp[1]); j++)
      for (let i = Math.floor((s.x - thicknessMm - o[0]) / sp[0]); i <= Math.ceil((s.x + thicknessMm - o[0]) / sp[0]); i++)
        if (i >= 0 && j >= 0 && i < nx && j < ny) out.push(i + nx * (j + ny * k));
  }
  return out;
}
