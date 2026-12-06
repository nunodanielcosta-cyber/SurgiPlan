/**
 * Volumes-alvo clínicos para radioterapia adjuvante (proposta para o radioterapeuta):
 *  - CTV do leito tumoral (leito + 5–10 mm, dentro do corpo): 60 Gy; 66 Gy se margem positiva/próxima
 *    ou extensão extraganglionar (ENE);
 *  - níveis esvaziados com pN+: 60 Gy (66 Gy na zona do gânglio com ENE);
 *  - níveis em risco não esvaziados / pN0 eletivos: 54 Gy (50–56).
 * Sem sobreposição: cada voxel fica no volume de dose mais alta. Exportável em RTSTRUCT.
 */
import { LABEL_AIR, LABEL_NONE } from './labels';
import { chamferDistance } from './segmentation';
import type { Grid } from './hnCommon';

export interface CtvVolume {
  name: string;
  doseGy: number;
  voxels: number[];
  ml: number;
  why: string;
}

export interface AdjuvantInput {
  grid: Grid;
  labels: Uint8Array;
  bed: number[];
  highRisk?: number[];
  levels: Map<string, number[]>;
  /** níveis esvaziados (chaves do mapa) */
  dissected: string[];
  /** níveis em risco que não foram esvaziados (eletivos) */
  elective: string[];
  /** lados com gânglios positivos */
  pnPositive: ('dta.' | 'esq.')[];
  ene: boolean;
  closeOrPositiveMargin: boolean;
  bedMarginMm?: number;
}

export function adjuvantCTV(a: AdjuvantInput): { volumes: CtvVolume[]; notes: string[] } {
  const g = a.grid;
  const n = g.dims[0] * g.dims[1] * g.dims[2];
  const vx = g.spacing[0] * g.spacing[1] * g.spacing[2];
  const dose = new Float32Array(n);
  const tag = new Int16Array(n).fill(-1);
  const defs: { name: string; doseGy: number; why: string }[] = [];
  const put = (vox: Iterable<number>, d: number, name: string, why: string) => {
    let id = defs.findIndex((x) => x.name === name);
    if (id < 0) id = defs.push({ name, doseGy: d, why }) - 1;
    for (const i of vox) {
      if (a.labels[i] === LABEL_NONE || a.labels[i] === LABEL_AIR) continue;
      if (d > dose[i]) {
        dose[i] = d;
        tag[i] = id;
      }
    }
  };
  const notes: string[] = [];
  // leito + margem
  const m = a.bedMarginMm ?? 7;
  if (a.bed.length) {
    const seed = new Uint8Array(n);
    for (const i of a.bed) seed[i] = 1;
    const dist = chamferDistance(seed, g.dims, g.spacing, m + 2);
    const bedVox: number[] = [];
    for (let i = 0; i < n; i++) if (dist[i] <= m) bedVox.push(i);
    const high = a.closeOrPositiveMargin || a.ene;
    put(bedVox, high ? 66 : 60, `CTV ${high ? 66 : 60} Gy — leito tumoral`, high ? 'Margem próxima/positiva ou ENE: reforço a 66 Gy (± quimioterapia concomitante).' : `Leito + ${m} mm, dentro do corpo.`);
    if (a.highRisk?.length) put(a.highRisk, 66, 'CTV 66 Gy — margem em risco', 'Zona de margem próxima/positiva provável.');
  } else notes.push('Sem leito tumoral: marque o leito no cartão «Leito operatório» primeiro.');
  for (const k of a.dissected) {
    const vox = a.levels.get(k);
    if (!vox) continue;
    const side = /esq\./.test(k) ? 'esq.' : /dta\./.test(k) ? 'dta.' : null;
    const pos = side ? a.pnPositive.includes(side) : a.pnPositive.length > 0;
    put(vox, pos ? 60 : 54, `CTV ${pos ? 60 : 54} Gy — níveis esvaziados ${side ?? ''}`.trim(), pos ? 'Pescoço pN+ deste lado.' : 'Pescoço esvaziado pN0: eletivo.');
  }
  for (const k of a.elective) {
    const vox = a.levels.get(k);
    if (vox) put(vox, 54, 'CTV 54 Gy — eletivo', 'Níveis em risco não esvaziados.');
  }
  if (a.ene) notes.push('ENE: 66 Gy na região do gânglio com extensão extraganglionar (contorne-a à mão a partir da peça) e quimioterapia concomitante.');
  notes.push('Proposta para discussão: o radioterapeuta define os CTV/PTV finais no sistema de planeamento.');
  const by: number[][] = defs.map(() => []);
  for (let i = 0; i < n; i++) if (tag[i] >= 0) by[tag[i]].push(i);
  const volumes = defs.map((d, k) => ({ ...d, voxels: by[k], ml: Math.round((by[k].length * vx) / 100) / 10 })).filter((v) => v.voxels.length);
  return { volumes: volumes.sort((x, y) => y.doseGy - x.doseGy), notes };
}
