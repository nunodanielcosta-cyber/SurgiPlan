/**
 * Leito operatório para a radioterapia pós-operatória: a partir do que o plano removeu e do tumor,
 * marca o leito tumoral (cavidade + anel), as zonas de margem próxima (< 5 mm) e de margem positiva
 * provável (≤ 1 mm), e o tumor que fica fora da ressecção. Gera estruturas exportáveis em RTSTRUCT/SEG.
 *
 * É uma projeção do PLANO; depois da cirurgia, a anatomia patológica (margens reais, extensão
 * extraganglionar) manda — estas zonas são para discutir com a radioterapia, não para substituir o
 * relatório anatomopatológico.
 */
import { LABEL_AIR, LABEL_NONE } from './labels';
import { chamferDistance } from './segmentation';
import { round, type Grid } from './hnCommon';

export interface BedOptions {
  /** margem considerada próxima (mm) */
  closeMm?: number;
  /** margem considerada positiva (mm) */
  positiveMm?: number;
  /** anel do leito tumoral à volta da cavidade (mm) */
  bedRingMm?: number;
  /** alargamento das zonas de risco (mm) */
  riskRingMm?: number;
}

export interface BedResult {
  removedMl: number;
  tumorMl: number;
  /** % do tumor dentro da ressecção */
  tumorRemovedPct: number;
  residualMl: number;
  /** margem mínima entre o tumor e a superfície da ressecção (mm) */
  minMarginMm: number | null;
  /** % da superfície de ressecção junto ao tumor (≤ 10 mm) com margem próxima */
  closeSurfacePct: number;
  bedVoxels: number[];
  highRiskVoxels: number[];
  positiveVoxels: number[];
  residualVoxels: number[];
  advice: string[];
}

/** Recorta a grelha à caixa dos voxels marcados + margem, calcula a distância e devolve um acessor. */
function croppedDistance(g: Grid, seeds: ArrayLike<number>, box: [number, number, number, number, number, number], maxMm: number) {
  const [nx, ny] = g.dims, sl = nx * ny;
  const [i0, i1, j0, j1, k0, k1] = box;
  const cx = i1 - i0 + 1, cy = j1 - j0 + 1, cz = k1 - k0 + 1;
  const seed = new Uint8Array(cx * cy * cz);
  for (let q = 0; q < seeds.length; q++) {
    const id = seeds[q];
    const i = id % nx, j = Math.floor(id / nx) % ny, k = Math.floor(id / sl);
    if (i < i0 || i > i1 || j < j0 || j > j1 || k < k0 || k > k1) continue;
    seed[i - i0 + cx * (j - j0 + cy * (k - k0))] = 1;
  }
  // a transformada satura em maxDist: satura um pouco acima para «within(maxMm)» não apanhar tudo
  const d = chamferDistance(seed, [cx, cy, cz], g.spacing, maxMm + 2);
  return {
    at(id: number) {
      const i = id % nx, j = Math.floor(id / nx) % ny, k = Math.floor(id / sl);
      if (i < i0 || i > i1 || j < j0 || j > j1 || k < k0 || k > k1) return Infinity;
      return d[i - i0 + cx * (j - j0 + cy * (k - k0))];
    },
    *within(mm: number) {
      for (let k = 0; k < cz; k++)
        for (let j = 0; j < cy; j++)
          for (let i = 0; i < cx; i++) {
            const v = d[i + cx * (j + cy * k)];
            if (v <= mm) yield i + i0 + nx * (j + j0 + ny * (k + k0));
          }
    },
  };
}

export function operativeBed(g: Grid, labels: Uint8Array, removed: ArrayLike<number>, tumor: ArrayLike<number>, o: BedOptions = {}): BedResult {
  const closeMm = o.closeMm ?? 5, posMm = o.positiveMm ?? 1, ringMm = o.bedRingMm ?? 10, riskMm = o.riskRingMm ?? 5;
  const [nx, ny, nz] = g.dims, sl = nx * ny;
  const vx = g.spacing[0] * g.spacing[1] * g.spacing[2];
  if (!removed.length) throw new Error('O plano ainda não remove tecido: aplique a ressecção (peça/margem) primeiro.');
  const rem = new Set<number>();
  for (let q = 0; q < removed.length; q++) rem.add(removed[q]);
  // caixa: removido + tumor + 20 mm
  let i0 = nx, i1 = 0, j0 = ny, j1 = 0, k0 = nz, k1 = 0;
  const grow = (id: number) => {
    const i = id % nx, j = Math.floor(id / nx) % ny, k = Math.floor(id / sl);
    if (i < i0) i0 = i;
    if (i > i1) i1 = i;
    if (j < j0) j0 = j;
    if (j > j1) j1 = j;
    if (k < k0) k0 = k;
    if (k > k1) k1 = k;
  };
  for (const id of rem) grow(id);
  for (let q = 0; q < tumor.length; q++) grow(tumor[q]);
  const pad = [0, 1, 2].map((a) => Math.ceil(20 / g.spacing[a]));
  const box: [number, number, number, number, number, number] = [
    Math.max(0, i0 - pad[0]), Math.min(nx - 1, i1 + pad[0]), Math.max(0, j0 - pad[1]), Math.min(ny - 1, j1 + pad[1]), Math.max(0, k0 - pad[2]), Math.min(nz - 1, k1 + pad[2]),
  ];
  const tissue = (id: number) => labels[id] !== LABEL_NONE && labels[id] !== LABEL_AIR && !rem.has(id);

  // tumor dentro/fora da peça
  let tIn = 0;
  const residualVoxels: number[] = [];
  for (let q = 0; q < tumor.length; q++) {
    // removido, ou já sem tecido no plano (ar/fundo depois da ressecção)
    if (rem.has(tumor[q]) || labels[tumor[q]] === LABEL_NONE || labels[tumor[q]] === LABEL_AIR) tIn++;
    else residualVoxels.push(tumor[q]);
  }
  const dT = tumor.length ? croppedDistance(g, tumor, box, 30) : null;

  // superfície de ressecção: tecido que fica, encostado ao removido
  const surface: number[] = [];
  const offs = [1, -1, nx, -nx, sl, -sl];
  for (const id of rem)
    for (const of of offs) {
      const n = id + of;
      if (n >= 0 && n < labels.length && tissue(n)) surface.push(n);
    }
  const surf = [...new Set(surface)];
  let minMargin = Infinity, near = 0, close = 0;
  const closeSeeds: number[] = [], posSeeds: number[] = [];
  if (dT)
    for (const id of surf) {
      const d = dT.at(id);
      if (d < minMargin) minMargin = d;
      if (d <= 10) near++;
      if (d < closeMm) {
        close++;
        closeSeeds.push(id);
      }
      if (d <= posMm) posSeeds.push(id);
    }
  // leito: cavidade + anel de tecido
  const dR = croppedDistance(g, [...rem], box, ringMm);
  const bedVoxels: number[] = [];
  for (const id of dR.within(ringMm)) if (rem.has(id) || tissue(id)) bedVoxels.push(id);
  const ring = (seeds: number[]) => {
    if (!seeds.length) return [];
    const d = croppedDistance(g, seeds, box, riskMm);
    const out: number[] = [];
    for (const id of d.within(riskMm)) if (tissue(id) || rem.has(id)) out.push(id);
    return out;
  };
  const highRiskVoxels = ring(closeSeeds);
  const positiveVoxels = ring(posSeeds);
  const tumorRemovedPct = tumor.length ? round((100 * tIn) / tumor.length, 1) : 0;
  const advice: string[] = [];
  if (!tumor.length) advice.push('Sem estrutura «Tumor»: só o leito operatório foi marcado.');
  if (residualVoxels.length) advice.push(`Tumor fora da peça planeada (${round((residualVoxels.length * vx) / 1000, 2)} ml): rever o plano ou assinalar como doença residual (GTV).`);
  if (posSeeds.length) advice.push('Margem ≤ 1 mm prevista: se confirmada na anatomia patológica (R1), discutir quimiorradioterapia adjuvante e reforço de dose nesta zona.');
  else if (closeSeeds.length) advice.push(`Margem próxima (< ${closeMm} mm) em ${round((100 * close) / Math.max(1, near), 0)} % da superfície junto ao tumor: zona de alto risco para o CTV pós-operatório.`);
  else if (tumor.length) advice.push(`Margens ≥ ${closeMm} mm em toda a superfície prevista.`);
  advice.push('Exporte em RTSTRUCT (Exame → Hospital) para o planeamento de radioterapia; confirme com o relatório anatomopatológico e a extensão extraganglionar.');
  return {
    removedMl: round((rem.size * vx) / 1000, 1), tumorMl: round((tumor.length * vx) / 1000, 2), tumorRemovedPct, residualMl: round((residualVoxels.length * vx) / 1000, 2),
    minMarginMm: Number.isFinite(minMargin) ? round(minMargin, 1) : null, closeSurfacePct: near ? round((100 * close) / near, 0) : 0,
    bedVoxels, highRiskVoxels, positiveVoxels, residualVoxels, advice,
  };
}

/** Índices removidos por uma lista de diffs (tecido que passou a fundo/ar). */
export function removedFromDiffs(diffs: { indices: Int32Array; before: Uint8Array; after: Uint8Array }[]): number[] {
  const out = new Set<number>();
  for (const d of diffs)
    for (let q = 0; q < d.indices.length; q++) {
      const b = d.before[q], a = d.after[q];
      if (b !== LABEL_NONE && b !== LABEL_AIR && (a === LABEL_NONE || a === LABEL_AIR)) out.add(d.indices[q]);
      else if (a !== LABEL_NONE && a !== LABEL_AIR) out.delete(d.indices[q]);
    }
  return [...out];
}
