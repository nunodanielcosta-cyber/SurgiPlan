/**
 * Tiroidectomia e traqueotomia executadas no modelo (como as outras ressecções: um Diff que remove
 * os voxels e entra no histórico/desfazer).
 *
 *  - Tiroidectomia: lobo-istmectomia direita/esquerda ou total, ± esvaziamento central (nível VI)
 *    ipsilateral ou bilateral. Mede a distância da peça aos trajetos ESTIMADOS dos recorrentes e
 *    quanto das zonas prováveis das paratiroides foi removido (→ autotransplante, risco de hipocalcemia).
 *  - Traqueotomia: estoma no nível escolhido (anéis 1–2, 2–3, 3–4), cirúrgica (janela ~14 × 12 mm)
 *    ou percutânea (dilatação ~8 × 7 mm); istmo seccionado se atravessado, vasos no trajeto, tronco
 *    braquiocefálico, e cânula (diâmetro pelo lúmen, extensão proximal se a traqueia é profunda).
 */
import { LABEL_AIR, LABEL_FAT, LABEL_NONE } from './labels';
import { idsMatching, posOf, round, sphereVoxels, voxelsOf, type RegionInput } from './hnCommon';
import { thyroidAnalysis, type ThyroidReport } from './thyroid';
import { airwayReport } from './airway';
import type { Diff } from './edits';
import type { Vec3 } from './volume';

const GLAND = /tiroide|tiróide|thyroid/i;
const NOT_GLAND = /cartilagem|cartilage|paratir/i;
const KEEP_CENTRAL = /esófago|esofago|traqueia|cricoide|cartilagem|carótida|jugular|tronco|subclávia|nervo/i;

function makeDiff(labels: Uint8Array, idx: Iterable<number>): Diff {
  const s = [...new Set(idx)].filter((i) => labels[i] !== LABEL_NONE).sort((a, b) => a - b);
  return { indices: Int32Array.from(s), before: Uint8Array.from(s.map((i) => labels[i])), after: new Uint8Array(s.length) };
}

export type ThyroidExtent = 'lobectomia dta.' | 'lobectomia esq.' | 'total';
export type CentralNeck = 'nenhum' | 'ipsilateral' | 'bilateral';

export interface ThyroidectomyResult {
  diff: Diff;
  extent: ThyroidExtent;
  central: CentralNeck;
  removedMl: number;
  glandRemovedMl: number;
  glandLeftMl: number;
  centralMl: number;
  nerves: { name: string; side: 'dta' | 'esq'; distMm: number | null; atRisk: boolean; points: Vec3[] }[];
  parathyroids: { name: string; removedPct: number; center: Vec3; radiusMm: number }[];
  hypocalcemiaRisk: 'baixo' | 'moderado' | 'elevado';
  notes: string[];
}

export function simulateThyroidectomy(inp: RegionInput, o: { extent: ThyroidExtent; central: CentralNeck; report?: ThyroidReport }): ThyroidectomyResult {
  const { vol: g, labels, structs, names, midX } = inp;
  const sp = g.spacing, vx = sp[0] * sp[1] * sp[2];
  const rep = o.report ?? thyroidAnalysis(inp);
  const gland = voxelsOf(structs, idsMatching(names, GLAND, NOT_GLAND)).filter((i) => labels[i] !== LABEL_NONE);
  const nod = voxelsOf(structs, idsMatching(names, /nódulo|nodulo|nodule/i));
  const ISTHMUS = 7;
  const side = o.extent === 'lobectomia dta.' ? -1 : o.extent === 'lobectomia esq.' ? 1 : 0; // dta. = x < midX
  const inExtent = (p: Vec3) => side === 0 || (side < 0 ? p[0] < midX + ISTHMUS : p[0] > midX - ISTHMUS);
  const glandRm = [...gland, ...nod].filter((i) => labels[i] !== LABEL_NONE && inExtent(posOf(g, i)));
  // compartimento central: só gordura/partes moles, sem traqueia, esófago, vasos ou nervos
  const keepIds = structs ? idsMatching(names, KEEP_CENTRAL) : new Set<number>();
  let centralRm: number[] = [];
  if (o.central !== 'nenhum') {
    const cs = o.central === 'bilateral' || side === 0 ? 0 : side;
    // lúmen da traqueia por corte (ar perto da linha média): o nível VI é pré/paratraqueal e paraesofágico,
    // profundo aos músculos pré-tiroideus — a gordura subcutânea anterior não entra
    const [nx, ny] = g.dims, sl = nx * ny, o0 = g.origin;
    const lumen = new Map<number, { x0: number; x1: number; y0: number; y1: number }>();
    for (const i of rep.centralVoxels) lumen.set(Math.floor(i / sl), { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity });
    for (const k of lumen.keys()) {
      const b = lumen.get(k)!;
      for (let j = 0; j < ny; j++)
        for (let ii = 0; ii < nx; ii++) {
          const x = o0[0] + ii * sp[0];
          if (Math.abs(x - midX) > 15 || labels[k * sl + j * nx + ii] !== LABEL_AIR) continue;
          const y = o0[1] + j * sp[1];
          if (y < b.y0) b.y0 = y;
          if (y > b.y1) b.y1 = y;
          if (x < b.x0) b.x0 = x;
          if (x > b.x1) b.x1 = x;
        }
    }
    // sem fúrcula nem tronco braquiocefálico no exame: ≈ 25 mm abaixo do polo inferior da glândula
    let zLow = -Infinity;
    if (rep.centralBounds.bottom === 'fim do exame' && gland.length) {
      let gz = Infinity;
      for (const i of gland) gz = Math.min(gz, posOf(g, i)[2]);
      zLow = gz - 25;
    }
    centralRm = rep.centralVoxels.filter((i) => {
      if (o0[2] + Math.floor(i / sl) * sp[2] < zLow) return false;
      const b = lumen.get(Math.floor(i / sl));
      if (!b || !Number.isFinite(b.y0)) return false;
      const p = posOf(g, i);
      if (p[1] < b.y0 - 6 || p[1] > b.y1 + 10 || p[0] < b.x0 - 12 || p[0] > b.x1 + 12) return false;
      // o esvaziamento tira o tecido adiposo-ganglionar; músculos (pré-tiroideus, pré-vertebrais) ficam
      if (labels[i] !== LABEL_FAT) return false;
      if (structs && keepIds.has(structs[i])) return false;
      const x = p[0];
      return cs === 0 || (cs < 0 ? x < midX + 8 : x > midX - 8);
    });
  }
  const all = [...glandRm, ...centralRm];
  if (!all.length) throw new Error('Nada a remover: a tiroide já foi removida neste plano?');
  const diff = makeDiff(labels, all);
  const rmSet = new Set(diff.indices);
  // nervos: distância do trajeto estimado à peça
  const rmPts = [...rmSet].filter((_, q) => q % 3 === 0).map((i) => posOf(g, i));
  const nerves = rep.nerves.map((n) => {
    let d = Infinity;
    for (const p of n.points) for (const q of rmPts) {
      const dd = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      if (dd < d) d = dd;
    }
    const relevant = side === 0 || (side < 0 ? n.side === 'dta' : n.side === 'esq');
    return { name: n.name, side: n.side, distMm: Number.isFinite(d) ? round(d, 1) : null, atRisk: relevant && d < 10, points: n.points };
  });
  const parathyroids = rep.parathyroids.map((z) => {
    const vox = sphereVoxels(g, z.center, z.radiusMm);
    const rm = vox.filter((i) => rmSet.has(i) || labels[i] === LABEL_NONE).length;
    return { name: z.name, removedPct: vox.length ? Math.round((100 * rm) / vox.length) : 0, center: z.center, radiusMm: z.radiusMm };
  });
  const glandMl = round((gland.length * vx) / 1000, 1);
  const glandRemovedMl = round((glandRm.length * vx) / 1000, 1);
  const lost = parathyroids.filter((p) => p.removedPct >= 50).length;
  const hypocalcemiaRisk: ThyroidectomyResult['hypocalcemiaRisk'] = side !== 0 ? 'baixo' : o.central === 'bilateral' || lost >= 2 ? 'elevado' : 'moderado';
  const notes: string[] = [];
  notes.push(side === 0 ? 'Tiroidectomia total.' : `Lobo-istmectomia ${o.extent === 'lobectomia dta.' ? 'direita' : 'esquerda'}.`);
  if (o.central !== 'nenhum') notes.push(`Esvaziamento central (nível VI) ${o.central}: ${round((centralRm.length * vx) / 1000, 1)} ml — traqueia, esófago e vasos preservados.`);
  for (const n of nerves.filter((x) => x.atRisk)) notes.push(`${n.name}: a ${n.distMm} mm da peça — identificar e preservar (neuromonitorização).`);
  if (side === 0) notes.push('Bilateral: se perda de sinal do recorrente no 1.º lado, considerar adiar o 2.º lado (tiroidectomia estadiada).');
  for (const p of parathyroids.filter((x) => x.removedPct >= 50)) notes.push(`${p.name}: ${p.removedPct} % da zona provável na peça — procurar na peça e autotransplantar.`);
  notes.push(hypocalcemiaRisk === 'baixo' ? 'Hipocalcemia improvável (paratiroides contralaterais intactas).' : `Risco de hipocalcemia ${hypocalcemiaRisk}: PTH às 4–6 h e cálcio; cálcio/calcitriol profilático se PTH baixa.`);
  return {
    diff, extent: o.extent, central: o.central,
    removedMl: round((diff.indices.length * vx) / 1000, 1), glandRemovedMl, glandLeftMl: round(Math.max(0, glandMl - glandRemovedMl), 1),
    centralMl: round((centralRm.length * vx) / 1000, 1), nerves, parathyroids, hypocalcemiaRisk, notes,
  };
}

export type TracheostomyLevel = '1-2' | '2-3' | '3-4';

export interface TracheostomyResult {
  diff: Diff;
  level: TracheostomyLevel;
  technique: 'cirúrgica' | 'percutânea';
  z: number;
  skinPoint: Vec3;
  skinToTracheaMm: number;
  isthmusDivided: boolean;
  vesselsInPath: string[];
  bctBelowMm: number | null;
  lumenWidthMm: number | null;
  cannula: { idMm: number; odMm: number; proximalXL: boolean; text: string };
  percutaneousOk: boolean;
  alerts: string[];
  notes: string[];
}

const CANNULAS: [number, number][] = [[6, 8.3], [7, 9.6], [8, 10.9], [9, 12.1], [10, 13.3]];

export function simulateTracheostomy(inp: RegionInput, o: { level: TracheostomyLevel; technique: 'cirúrgica' | 'percutânea' }): TracheostomyResult {
  const { vol: g, labels, structs, names, midX } = inp;
  const [nx, ny, nz] = g.dims, sp = g.spacing, or = g.origin;
  const rep = airwayReport(g, labels, structs, names, midX);
  const cric = rep.landmarks.cricoidBottomZ;
  if (cric === undefined || !rep.tracheostomy) throw new Error('Sem cricoide/traqueia identificadas: corra a IA «Ossos e vasos do pescoço» e analise a via aérea.');
  // cada anel + ligamento ≈ 4,5 mm abaixo do bordo inferior da cricoide
  const ring = { '1-2': 1, '2-3': 2, '3-4': 3 }[o.level];
  const z = cric - ring * 4.5 - 1.5;
  const surg = o.technique === 'cirúrgica';
  const hw = surg ? 7 : 4, hz = surg ? 6 : 3.5;
  // pele na linha média a esta altura: primeiro voxel não-vazio a partir da frente
  const k0 = Math.max(0, Math.round((z - hz - or[2]) / sp[2])), k1 = Math.min(nz - 1, Math.round((z + hz - or[2]) / sp[2]));
  const kc = Math.round((z - or[2]) / sp[2]), ic = Math.round((midX - or[0]) / sp[0]);
  let jSkin = -1;
  for (let j = 0; j < ny; j++) if (labels[ic + nx * (j + ny * kc)] !== LABEL_NONE) { jSkin = j; break; }
  if (jSkin < 0) throw new Error('Pele anterior não encontrada a esta altura.');
  // lúmen: primeiro ar depois de tecido
  let jLumen = -1;
  for (let j = jSkin + 1; j < ny; j++) if (labels[ic + nx * (j + ny * kc)] === LABEL_AIR) { jLumen = j; break; }
  if (jLumen < 0) throw new Error('Lúmen traqueal não encontrado a esta altura.');
  const depth = (jLumen - jSkin) * sp[1];
  const idx: number[] = [];
  const i0 = Math.max(0, Math.round((midX - hw - or[0]) / sp[0])), i1 = Math.min(nx - 1, Math.round((midX + hw - or[0]) / sp[0]));
  const jMax = Math.min(ny - 1, jLumen + Math.ceil(3 / sp[1]));
  for (let k = k0; k <= k1; k++)
    for (let i = i0; i <= i1; i++) {
      // estoma elíptico
      const ex = (or[0] + i * sp[0] - midX) / hw, ez = (or[2] + k * sp[2] - z) / hz;
      if (ex * ex + ez * ez > 1) continue;
      for (let j = Math.max(0, jSkin - 2); j <= jMax; j++) {
        const q = i + nx * (j + ny * k);
        if (labels[q] === LABEL_AIR && j >= jLumen - 1) break;
        if (labels[q] !== LABEL_NONE && labels[q] !== LABEL_AIR) idx.push(q);
      }
    }
  const diff = makeDiff(labels, idx);
  const rmNames = new Map<string, number>();
  if (structs) for (const i of diff.indices) {
    const n = names.get(structs[i]);
    if (n) rmNames.set(n, (rmNames.get(n) ?? 0) + 1);
  }
  const isthmusDivided = [...rmNames.keys()].some((n) => GLAND.test(n) && !NOT_GLAND.test(n));
  const vesselsInPath = [...rmNames.keys()].filter((n) => /artéria|veia|tronco|carótida|jugular|subclávia/i.test(n));
  // largura do lúmen (transversal) 3 mm atrás da parede anterior
  const jw = Math.min(ny - 1, jLumen + Math.round(3 / sp[1]));
  let w = 0;
  for (let i = 0; i < nx; i++) if (labels[i + nx * (jw + ny * kc)] === LABEL_AIR && Math.abs(or[0] + i * sp[0] - midX) < 15) w++;
  const lumenWidthMm = w ? round(w * sp[0], 1) : null;
  const maxOD = lumenWidthMm ? Math.min(13.5, lumenWidthMm * 0.75) : 10.9;
  const pick = [...CANNULAS].reverse().find(([, od]) => od <= maxOD) ?? CANNULAS[0];
  const proximalXL = depth > 30;
  const bct = rep.tracheostomy.bct;
  const bctBelowMm = bct ? round(bct.topZ !== undefined ? z - bct.topZ : bct.distanceBelowSiteMm, 0) : null;
  const alerts: string[] = [];
  if (vesselsInPath.length) alerts.push(`Vasos no trajeto do estoma: ${vesselsInPath.join(', ')} — laquear/afastar.`);
  if (bctBelowMm !== null && bctBelowMm < 15) alerts.push(`Tronco braquiocefálico a ${bctBelowMm} mm abaixo do estoma: risco de fístula traqueoinominada — preferir anel mais alto e cânula curta.`);
  if (o.level === '1-2') alerts.push('1.º anel: risco de estenose subglótica/condrite da cricoide.');
  if (depth > 35) alerts.push(`Traqueia profunda (${round(depth, 0)} mm): técnica cirúrgica e cânula de extensão proximal.`);
  const percutaneousOk = depth <= 35 && !vesselsInPath.length && (bctBelowMm === null || bctBelowMm >= 15);
  const notes: string[] = [];
  notes.push(`${surg ? 'Traqueotomia cirúrgica' : 'Traqueotomia percutânea (dilatação)'} entre os anéis ${o.level}, ≈ ${round(cric - z, 0)} mm abaixo da cricoide.`);
  if (isthmusDivided) notes.push(surg ? 'Istmo da tiroide atravessado: seccionar e laquear (ou afastar para cima).' : 'Istmo no trajeto da punção: risco de hemorragia — orientar por ecografia ou preferir técnica cirúrgica.');
  if (surg) notes.push('Janela na parede anterior (ou retalho de Björk de base inferior, que facilita a recanulação).');
  const pt = (x: number) => String(x).replace('.', ',');
  notes.push(`Cânula: DI ${pick[0]} mm (DE ${pt(pick[1])} mm)${proximalXL ? ', com extensão proximal (XLT)' : ''}${lumenWidthMm ? ` — lúmen de ${pt(lumenWidthMm)} mm` : ''}.`);
  notes.push(percutaneousOk ? 'Anatomia compatível com técnica percutânea (com broncoscopia).' : 'Técnica cirúrgica preferível.');
  return {
    diff, level: o.level, technique: o.technique, z: round(z, 1), skinPoint: posOf(g, ic + nx * (jSkin + ny * kc)), skinToTracheaMm: round(depth, 1),
    isthmusDivided, vesselsInPath, bctBelowMm, lumenWidthMm,
    cannula: { idMm: pick[0], odMm: pick[1], proximalXL, text: `DI ${pick[0]} / DE ${String(pick[1]).replace('.', ',')} mm${proximalXL ? ' XLT proximal' : ''}` },
    percutaneousOk, alerts, notes,
  };
}
