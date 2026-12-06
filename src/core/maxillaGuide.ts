/**
 * Guia de corte para maxilectomia e molde do obturador, a partir da ressecção óssea simulada:
 *  - guia: casca de 3 mm sobre a superfície do osso que FICA (face anterior da maxila, palato pelo
 *    lado oral), numa faixa de 10 mm à volta da linha de osteotomia; o bordo da guia fica a 1 mm do
 *    corte, para a serra seguir o bordo. Furos de 1,5 mm para parafusos de fixação longe do corte.
 *  - obturador: o volume ressecado abaixo da órbita (bolbo), reduzido 1 mm para o revestimento;
 *    a placa palatina é feita pelo protésico sobre o modelo.
 */
import { LABEL_AIR, LABEL_BONE, LABEL_NONE } from './labels';
import { chamferDistance } from './segmentation';
import { posOf, round, type RegionInput } from './hnCommon';
import { maxillaRefs } from './maxillectomy';
import type { Diff } from './edits';
import type { Vec3 } from './volume';

export interface MaxillaGuideResult {
  guide: number[];
  screws: Vec3[];
  obturator: number[];
  guideCm3: number;
  obturatorMl: number;
  /** área da superfície de osteotomia (cm²) */
  cutCm2: number;
  notes: string[];
}

export function maxillaGuide(inp: RegionInput, diffs: Diff[], o: { thicknessMm?: number; extentMm?: number; kerfMm?: number } = {}): MaxillaGuideResult {
  const g = inp.vol, labels = inp.labels;
  const [nx, ny, nz] = g.dims, sp = g.spacing;
  const n = nx * ny * nz, sl = nx * ny;
  const th = o.thicknessMm ?? 3, ext = o.extentMm ?? 10, kerf = o.kerfMm ?? 1;
  const removed = new Map<number, number>();
  for (const d of diffs) for (let k = 0; k < d.indices.length; k++) if (!removed.has(d.indices[k])) removed.set(d.indices[k], d.before[k]);
  const rmBone = new Uint8Array(n);
  let nb = 0;
  for (const [i, b] of removed) if (b === LABEL_BONE && labels[i] !== LABEL_BONE) {
    rmBone[i] = 1;
    nb++;
  }
  if (nb < 10) throw new Error('As ressecções do plano não removem osso da maxila: simule primeiro a maxilectomia.');
  const { palateZ, globeZ, yFront } = maxillaRefs(inp);
  // osso que fica, perto do corte
  const dCut = chamferDistance(rmBone, g.dims, sp, ext + th + 2);
  const keep = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (labels[i] === LABEL_BONE && dCut[i] <= ext + th) keep[i] = 1;
  const dKeep = chamferDistance(keep, g.dims, sp, th + 1);
  // superfície de osteotomia: osso removido com vizinho (6) que fica
  let iface = 0;
  const nb6 = [1, -1, nx, -nx, sl, -sl];
  for (let i = 0; i < n; i++) if (rmBone[i]) for (const q of nb6) if (keep[i + q]) {
    iface++;
    break;
  }
  const guide: number[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i] || rmBone[i] || removed.has(i)) continue;
    const dk = dKeep[i];
    if (dk <= 0 || dk > th) continue;
    const dc = dCut[i];
    if (dc < kerf || dc > ext) continue;
    const l = labels[i];
    if (l === LABEL_NONE || l === LABEL_BONE) continue;
    const p = posOf(g, i);
    // sem a guia dentro do seio/nariz (ar acima do palato) nem atrás da maxila
    if (l === LABEL_AIR && p[2] > palateZ - 2) continue;
    if (p[1] > yFront + 55) continue;
    guide.push(i);
  }
  // parafusos: 3 pontos afastados do corte (8–10 mm), o mais distantes entre si
  const far = guide.filter((i) => dCut[i] >= ext - 2.5);
  const screws: Vec3[] = [];
  if (far.length) {
    const pts = far.filter((_, q) => q % 4 === 0).map((i) => posOf(g, i));
    screws.push(pts[0]);
    while (screws.length < 3 && screws.length < pts.length) {
      let best = -1, bd = -1;
      pts.forEach((p, q) => {
        const d = Math.min(...screws.map((s) => Math.hypot(p[0] - s[0], p[1] - s[1], p[2] - s[2])));
        if (d > bd) { bd = d; best = q; }
      });
      if (bd < 8) break;
      screws.push(pts[best]);
    }
  }
  // furos (1,5 mm) na guia
  const holeR = 0.75 + Math.max(sp[0], sp[1], sp[2]) / 2;
  const guideSet = new Set(guide);
  for (const s of screws) {
    const r = Math.ceil(holeR / Math.min(sp[0], sp[1], sp[2])) + 1;
    const ci = Math.round((s[0] - g.origin[0]) / sp[0]), cj = Math.round((s[1] - g.origin[1]) / sp[1]), ck = Math.round((s[2] - g.origin[2]) / sp[2]);
    for (let dk = -r; dk <= r; dk++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++)
      if (Math.hypot(di * sp[0], dj * sp[1], dk * sp[2]) <= holeR) guideSet.delete(ci + di + nx * (cj + dj + ny * (ck + dk)));
  }
  const guideOut = [...guideSet];
  // obturador: tudo o que foi removido abaixo da órbita, menos 1 camada (revestimento)
  const bulb = new Uint8Array(n);
  const zMax = globeZ - 14;
  for (const [i, b] of removed) {
    if (b === LABEL_NONE || labels[i] === LABEL_BONE) continue;
    const k = Math.floor(i / sl);
    if (g.origin[2] + k * sp[2] <= zMax) bulb[i] = 1;
  }
  const obturator: number[] = [];
  for (const [i] of removed) if (bulb[i] && nb6.every((q) => bulb[i + q])) obturator.push(i);
  const vx = sp[0] * sp[1] * sp[2];
  const notes: string[] = [];
  notes.push(`Guia de ${th} mm sobre o osso que fica, ${ext} mm à volta do corte; bordo a ${kerf} mm da osteotomia (a serra corre ao longo do bordo).`);
  if (screws.length) notes.push(`${screws.length} furo(s) de fixação de 1,5 mm (parafusos monocorticais de 5–7 mm).`);
  else notes.push('Superfície insuficiente para furos de fixação: fixe a guia com fio ou à mão.');
  notes.push('Imprimir em resina biocompatível esterilizável (ex.: classe IIa) e verificar o encaixe no modelo antes da cirurgia.');
  if (obturator.length) notes.push('Obturador: bolbo do defeito reduzido 1 mm; o protésico faz a placa palatina e os ganchos sobre o modelo impresso.');
  return {
    guide: guideOut, screws, obturator,
    guideCm3: round((guideOut.length * vx) / 1000, 1), obturatorMl: round((obturator.length * vx) / 1000, 1),
    cutCm2: round((iface * Math.cbrt(vx) ** 2) / 100, 1), notes,
  };
}
