/**
 * Esvaziamento cervical real vs planeado na TAC pós-operatória (no mesmo espaço da TAC pré):
 *  - por nível, % da gordura pré-operatória que já não é gordura (removida/substituída) → nível
 *    esvaziado ou não;
 *  - estruturas que deviam ficar (jugular interna, ECM, glândula submandibular…) ainda presentes?
 *  - gânglios da peça por nível («IIa 1/12; III 0/8») → taxa de metástase oculta por nível no registo.
 */
import type { Grid } from './hnCommon';

const FAT_LO = -200, FAT_HI = -30;
const isFat = (hu: number) => hu >= FAT_LO && hu <= FAT_HI;

export interface LevelCheck {
  key: string;
  planned: boolean;
  fatPreMl: number;
  removedPct: number;
  status: 'esvaziado' | 'parcial' | 'intacto';
  agrees: boolean;
}

export interface StructCheck {
  name: string;
  preserved: boolean;
  keptPct: number;
}

export function neckPlannedVsActual(inp: {
  grid: Grid;
  pre: Float32Array;
  post: Float32Array;
  levels: Map<string, number[]>;
  planned: string[];
  structures: { name: string; voxels: number[] }[];
}): { levels: LevelCheck[]; structures: StructCheck[]; agreementPct: number; lines: string[] } {
  const vx = inp.grid.spacing[0] * inp.grid.spacing[1] * inp.grid.spacing[2];
  const levels: LevelCheck[] = [];
  const noFat: string[] = [];
  for (const [key, vox] of inp.levels) {
    let fat = 0, gone = 0;
    for (const i of vox) {
      if (!isFat(inp.pre[i])) continue;
      fat++;
      if (!isFat(inp.post[i])) gone++;
    }
    if (fat < 20) {
      noFat.push(key);
      continue;
    }
    const pct = Math.round((100 * gone) / fat);
    const status: LevelCheck['status'] = pct >= 50 ? 'esvaziado' : pct >= 20 ? 'parcial' : 'intacto';
    const planned = inp.planned.includes(key);
    levels.push({ key, planned, fatPreMl: Math.round((fat * vx) / 100) / 10, removedPct: pct, status, agrees: planned ? status === 'esvaziado' : status === 'intacto' });
  }
  const structures: StructCheck[] = [];
  for (const s of inp.structures) {
    if (!s.voxels.length) continue;
    // mesma densidade (±80 HU) e não gordura/ar
    let kept = 0;
    for (const i of s.voxels) if (Math.abs(inp.post[i] - inp.pre[i]) <= 80 && inp.post[i] > FAT_HI) kept++;
    const pct = Math.round((100 * kept) / s.voxels.length);
    structures.push({ name: s.name, preserved: pct >= 50, keptPct: pct });
  }
  const agree = levels.length ? Math.round((100 * levels.filter((l) => l.agrees).length) / levels.length) : 0;
  const lines: string[] = [];
  const missed = levels.filter((l) => l.planned && l.status !== 'esvaziado');
  const extra = levels.filter((l) => !l.planned && l.status === 'esvaziado');
  lines.push(`Concordância nível a nível: ${agree} % (${levels.length} níveis).`);
  if (missed.length) lines.push('Planeados mas não (totalmente) esvaziados: ' + missed.map((l) => `${l.key} (${l.removedPct} %)`).join(', ') + '.');
  if (extra.length) lines.push('Esvaziados sem estar no plano: ' + extra.map((l) => l.key).join(', ') + '.');
  if (noFat.length) lines.push('Sem gordura suficiente na TAC pré para avaliar: ' + noFat.join(', ') + ' (confirme na peça).');
  const lost = structures.filter((s) => !s.preserved);
  if (lost.length) lines.push('Não encontradas na TAC pós-operatória (sacrificadas?): ' + lost.map((s) => s.name).join(', ') + '.');
  return { levels, structures, agreementPct: agree, lines };
}

/** «IIa 1/12; III 0/8; IV 0/5» → { IIA: {pos:1, total:12}, … } (chaves em maiúsculas). */
export function parseNodesByLevel(s: string): Record<string, { pos: number; total: number }> {
  const out: Record<string, { pos: number; total: number }> = {};
  for (const m of s.matchAll(/(I{1,3}V?|IV|V|VI|VII)\s*([ab]?)\s*[:=]?\s*(\d+)\s*\/\s*(\d+)/gi)) {
    const k = (m[1] + m[2]).toUpperCase();
    const prev = out[k] ?? { pos: 0, total: 0 };
    out[k] = { pos: prev.pos + Number(m[3]), total: prev.total + Number(m[4]) };
  }
  return out;
}
