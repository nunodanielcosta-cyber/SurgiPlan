/**
 * Recidiva e cirurgia de resgate: critérios de ressecabilidade a partir da imagem.
 *  - envolvimento circunferencial da carótida (graus, corte a corte): > 180° suspeito, ≥ 270° em geral
 *    irressecável sem sacrifício/bypass (teste de oclusão);
 *  - relação com a fáscia/músculos pré-vertebrais e com os corpos vertebrais;
 *  - extensão à base do crânio (tumor acima do plano da base);
 *  - crescimento face a um exame anterior (estrutura «Tumor … anterior/prévio») ou volume indicado;
 *  - margens de resgate (mais largas) e reconstrução vascularizada.
 */
import { LABEL_BONE } from './labels';
import { centroid, idsMatching, minDistance, posOf, round, tumorGroups, voxelsOf, type RegionInput } from './hnCommon';
import type { Vec3 } from './volume';

export interface CarotidContact {
  side: 'dta' | 'esq';
  name: string;
  maxDeg: number;
  /** extensão craniocaudal com contacto ≥ 180° (mm) */
  lengthOver180Mm: number;
  zAtMax: number | null;
  grade: 'sem contacto' | 'contacto < 180°' | '180–270°' | '≥ 270° (encarceramento)';
}

export interface SalvageReport {
  tumorMl: number;
  maxMm: number;
  carotid: CarotidContact[];
  prevertebral: { distMm: number | null; status: 'livre' | 'plano obliterado' | 'contacto — suspeita de invasão' };
  skullBase: { reaches: boolean; marginMm: number | null };
  growth: null | { previousMl: number; currentMl: number; pct: number; doublingDays: number | null };
  resectable: 'provável' | 'duvidosa' | 'improvável';
  occlusionTest: boolean;
  reasons: string[];
  plan: string[];
}

/** Graus de contacto do tumor à volta de um vaso, por corte axial (anel 1,5 mm fora da parede). */
export function vesselEncasement(inp: RegionInput, vesselVox: number[], tumorSet: Set<number>): { maxDeg: number; zAtMax: number | null; over180Mm: number } {
  const g = inp.vol;
  const [nx, ny, nz] = g.dims, sp = g.spacing, o = g.origin;
  const bySlice = new Map<number, number[]>();
  for (const i of vesselVox) {
    const k = Math.floor(i / (nx * ny));
    let a = bySlice.get(k);
    if (!a) bySlice.set(k, (a = []));
    a.push(i);
  }
  let maxDeg = 0, zAt: number | null = null, n180 = 0;
  for (const [k, vox] of bySlice) {
    if (vox.length < 3) continue;
    let cx = 0, cy = 0;
    for (const i of vox) {
      cx += i % nx;
      cy += Math.floor(i / nx) % ny;
    }
    cx /= vox.length;
    cy /= vox.length;
    const rPx = Math.sqrt((vox.length * sp[0] * sp[1]) / Math.PI) / sp[0];
    let hit = 0;
    const N = 36;
    for (let a = 0; a < N; a++) {
      const th = (2 * Math.PI * a) / N;
      let touched = false;
      // anel entre +0,5 e +2 mm fora da parede
      for (const dr of [0.5, 1.2, 2]) {
        const r = rPx + dr / sp[0];
        const i = Math.round(cx + r * Math.cos(th)), j = Math.round(cy + r * Math.sin(th));
        if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
        if (tumorSet.has(i + nx * (j + ny * k))) { touched = true; break; }
      }
      if (touched) hit++;
    }
    const deg = (360 * hit) / N;
    if (deg >= 180) n180++;
    if (deg > maxDeg) {
      maxDeg = deg;
      zAt = o[2] + k * sp[2];
    }
  }
  void nz;
  return { maxDeg: Math.round(maxDeg), zAtMax: zAt, over180Mm: round(n180 * sp[2]) };
}

export function salvageAnalysis(inp: RegionInput, o: { previousMl?: number | null; intervalDays?: number | null; priorRT?: boolean; tumorName?: RegExp } = {}): SalvageReport {
  const { vol: g, labels, structs, names, midX } = inp;
  const sp = g.spacing, vx = sp[0] * sp[1] * sp[2];
  const all = tumorGroups(g, structs, names, o.tumorName ?? /tumor|recidiva|neoplasia|lesão/i);
  const prevRe = /anterior|pr[ée]vio|pr[ée]-?rt|baseline/i;
  const cur = all.filter((t) => !prevRe.test(t.name));
  const prev = all.filter((t) => prevRe.test(t.name));
  const vox = cur.flatMap((t) => t.vox);
  if (vox.length < 5) throw new Error('Não há estrutura «Tumor»/«Recidiva» marcada.');
  const tumorSet = new Set(vox);
  const tp = vox.map((i) => posOf(g, i));
  const tc = centroid(tp);
  let maxMm = 0;
  const st = Math.max(1, Math.floor(tp.length / 250));
  for (let a = 0; a < tp.length; a += st) for (let b = a + st; b < tp.length; b += st) maxMm = Math.max(maxMm, Math.hypot(tp[a][0] - tp[b][0], tp[a][1] - tp[b][1], tp[a][2] - tp[b][2]));
  const reasons: string[] = [], plan: string[] = [];
  // ---------- carótidas
  const carotid: CarotidContact[] = [];
  const zLo = Math.min(...tp.map((p) => p[2])) - 5, zHi = Math.max(...tp.map((p) => p[2])) + 5;
  for (const id of idsMatching(names, /carótida|carotid/i, /externa|external/i)) {
    const name = names.get(id) ?? '';
    const vv = voxelsOf(structs, new Set([id])).filter((i) => {
      const z = posOf(g, i)[2];
      return z >= zLo && z <= zHi;
    });
    if (!vv.length) continue;
    const side: 'dta' | 'esq' = centroid(vv.slice(0, 50).map((i) => posOf(g, i)))[0] < midX ? 'dta' : 'esq';
    const e = vesselEncasement(inp, vv, tumorSet);
    const grade: CarotidContact['grade'] = e.maxDeg === 0 ? 'sem contacto' : e.maxDeg < 180 ? 'contacto < 180°' : e.maxDeg < 270 ? '180–270°' : '≥ 270° (encarceramento)';
    carotid.push({ side, name, maxDeg: e.maxDeg, lengthOver180Mm: e.over180Mm, zAtMax: e.zAtMax, grade });
  }
  const worst = Math.max(0, ...carotid.map((c) => c.maxDeg));
  // ---------- pré-vertebral: corpos vertebrais = osso perto da linha média, atrás da via aérea
  const vert: Vec3[] = [];
  {
    const [nx, ny] = g.dims;
    for (let i = 0; i < labels.length; i += 2) {
      if (labels[i] !== LABEL_BONE) continue;
      const p = posOf(g, i);
      if (Math.abs(p[0] - midX) > 16 || p[2] < zLo - 10 || p[2] > zHi + 10) continue;
      if (p[1] < tc[1] - 5 && p[1] < 5) continue; // osso anterior (mandíbula, hioide)
      vert.push(p);
    }
    void nx;
    void ny;
  }
  // só a face anterior da coluna (y mínimo por (x,z))
  const front = new Map<string, Vec3>();
  for (const p of vert) {
    const k = `${Math.round(p[0] / 3)},${Math.round(p[2] / 3)}`;
    const q = front.get(k);
    if (!q || p[1] < q[1]) front.set(k, p);
  }
  const md = front.size ? minDistance(tp.filter((_, q) => q % 2 === 0), [...front.values()], 60) : null;
  const pvDist = md ? round(Math.max(0, md.d - sp[0] / 2)) : null;
  const prevertebral: SalvageReport['prevertebral'] = {
    distMm: pvDist,
    status: pvDist === null || pvDist > 6 ? 'livre' : pvDist > 2 ? 'plano obliterado' : 'contacto — suspeita de invasão',
  };
  // ---------- base do crânio: tumor acima do teto da nasofaringe/forâmenes (~ cota das órbitas − 20)
  const globes = voxelsOf(structs, idsMatching(names, /globo|eye/i)).map((i) => posOf(g, i));
  const sbZ = globes.length ? centroid(globes)[2] - 18 : null;
  const top = Math.max(...tp.map((p) => p[2]));
  const skullBase = { reaches: sbZ !== null && top >= sbZ, marginMm: sbZ !== null ? round(sbZ - top) : null };
  // ---------- crescimento
  const curMl = (vox.length * vx) / 1000;
  const prevMl = prev.length ? (prev.reduce((a, t) => a + t.vox.length, 0) * vx) / 1000 : o.previousMl ?? null;
  let growth: SalvageReport['growth'] = null;
  if (prevMl && prevMl > 0) {
    const pct = Math.round(((curMl - prevMl) / prevMl) * 100);
    const dt = o.intervalDays && curMl > prevMl ? Math.round((o.intervalDays * Math.log(2)) / Math.log(curMl / prevMl)) : null;
    growth = { previousMl: round(prevMl, 1), currentMl: round(curMl, 1), pct, doublingDays: dt };
  }
  // ---------- veredito
  let score = 0;
  if (worst >= 270) { score += 3; reasons.push(`Carótida envolvida ${worst}° (≥ 270°): encarceramento — ressecção exigiria sacrifício/bypass da carótida.`); }
  else if (worst >= 180) { score += 2; reasons.push(`Carótida envolvida ${worst}° (180–270°): dissecção subadventicial difícil; preparar controlo vascular.`); }
  else if (worst > 0) reasons.push(`Contacto com a carótida ${worst}° (< 180°): geralmente dissecável.`);
  if (prevertebral.status.startsWith('contacto')) { score += 3; reasons.push('Contacto com a coluna/fáscia pré-vertebral: invasão pré-vertebral = irressecável (confirmar na RM, mobilidade ao exame).'); }
  else if (prevertebral.status === 'plano obliterado') { score += 1; reasons.push(`Plano de gordura pré-vertebral obliterado (${pvDist} mm).`); }
  if (skullBase.reaches) { score += 2; reasons.push('Chega à base do crânio: abordagem combinada com neurocirurgia; risco de margem positiva alto.'); }
  if (growth && growth.pct > 50) reasons.push(`Crescimento de ${growth.pct} % desde o exame anterior${growth.doublingDays ? ` (duplica em ≈ ${growth.doublingDays} dias)` : ''}.`);
  const resectable: SalvageReport['resectable'] = score >= 3 ? 'improvável' : score >= 1 ? 'duvidosa' : 'provável';
  const occlusionTest = worst >= 180;
  plan.push('Margens de resgate mais largas (≥ 1,5–2 cm) — o tumor recidivado infiltra de forma descontínua; cortes de congelação.');
  plan.push('PET-TC recente para excluir doença à distância antes do resgate.');
  if (o.priorRT ?? true) plan.push('Campo irradiado: reconstrução vascularizada (retalho livre ou grande peitoral) para cobrir carótida/faringe; vasos recetores fora do campo.');
  if (occlusionTest) plan.push('Teste de oclusão com balão da carótida e angio-TC/RM antes de decidir (sacrifício vs bypass vs não cirúrgico).');
  if (resectable === 'improvável') plan.push('Discutir alternativas: reirradiação, imunoterapia, cuidados de suporte.');
  return { tumorMl: round(curMl, 1), maxMm: round(maxMm + sp[0]), carotid, prevertebral, skullBase, growth, resectable, occlusionTest, reasons, plan };
}
