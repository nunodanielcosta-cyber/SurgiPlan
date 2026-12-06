/**
 * Comparação de planos alternativos (A/B): métricas objetivas de cada versão do plano, lado a lado.
 */
import { LABEL_BONE, LABEL_FAT, LABEL_NONE, LABEL_RECON, LABEL_SKIN, LABEL_SOFT } from './labels';
import type { Diff } from './edits';

export interface PlanMetrics {
  name: string;
  savedAt: string;
  steps: string[];
  /** volumes removidos por tecido (cm³) */
  removed: { skin: number; fat: number; soft: number; bone: number; total: number };
  /** reconstrução acrescentada (cm³) */
  reconCm3: number;
  /** estruturas atingidas pelas alterações: nome → cm³ removidos */
  structsHit: { name: string; cm3: number; critical: boolean }[];
  /** linhas livres (fíbula, mandíbula, implantes, margens…) */
  extra: { label: string; value: string }[];
  /** miniatura da vista 3D (data URL) */
  thumb?: string;
}

const strip = (h: string) => h.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

export function planMetrics(
  name: string,
  diffs: Diff[],
  stepTexts: string[],
  voxelMm3: number,
  structs: Uint8Array | null,
  structInfo: Map<number, { name: string; critical: boolean }>,
  extra: { label: string; value: string }[] = [],
): PlanMetrics {
  // efeito líquido: o primeiro "before" e o último "after" de cada voxel
  const first = new Map<number, number>(), last = new Map<number, number>();
  for (const d of diffs)
    for (let q = 0; q < d.indices.length; q++) {
      const id = d.indices[q];
      if (!first.has(id)) first.set(id, d.before[q]);
      last.set(id, d.after[q]);
    }
  const cm3 = voxelMm3 / 1000;
  const removed = { skin: 0, fat: 0, soft: 0, bone: 0, total: 0 };
  let recon = 0;
  const hit = new Map<number, number>();
  for (const [id, b] of first) {
    const a = last.get(id)!;
    if (a === LABEL_RECON && b !== LABEL_RECON) recon++;
    if (a === LABEL_NONE && b !== LABEL_NONE) {
      removed.total++;
      if (b === LABEL_SKIN) removed.skin++;
      else if (b === LABEL_FAT) removed.fat++;
      else if (b === LABEL_SOFT) removed.soft++;
      else if (b === LABEL_BONE || b === LABEL_RECON) removed.bone++;
      const s = structs ? structs[id] : 0;
      if (s) hit.set(s, (hit.get(s) ?? 0) + 1);
    }
  }
  for (const k of Object.keys(removed) as (keyof typeof removed)[]) removed[k] *= cm3;
  return {
    name,
    savedAt: new Date().toISOString(),
    steps: stepTexts.map(strip),
    removed,
    reconCm3: recon * cm3,
    structsHit: [...hit]
      .map(([id, n]) => ({ name: structInfo.get(id)?.name ?? `#${id}`, cm3: n * cm3, critical: !!structInfo.get(id)?.critical }))
      .filter((s) => s.cm3 >= 0.005)
      .sort((a, b) => Number(b.critical) - Number(a.critical) || b.cm3 - a.cm3),
    extra,
  };
}

export interface CompareRow {
  label: string;
  a: string;
  b: string;
  /** qual é "melhor" (menos tecido removido, menos estruturas críticas…), se aplicável */
  better?: 'a' | 'b';
}

const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }) : '—');

export function compareRows(A: PlanMetrics, B: PlanMetrics): CompareRow[] {
  const rows: CompareRow[] = [];
  const num = (label: string, a: number, b: number, unit: string, lowerBetter = true, d = 1) => {
    const better = Math.abs(a - b) < 0.05 ? undefined : (a < b) === lowerBetter ? 'a' : 'b';
    rows.push({ label, a: `${f(a, d)} ${unit}`, b: `${f(b, d)} ${unit}`, better });
  };
  rows.push({ label: 'Passos', a: String(A.steps.length), b: String(B.steps.length) });
  num('Tecido removido (total)', A.removed.total, B.removed.total, 'cm³');
  num('— pele', A.removed.skin, B.removed.skin, 'cm³', true, 2);
  num('— gordura', A.removed.fat, B.removed.fat, 'cm³');
  num('— músculo / partes moles', A.removed.soft, B.removed.soft, 'cm³');
  num('— osso', A.removed.bone, B.removed.bone, 'cm³');
  rows.push({ label: 'Reconstrução acrescentada', a: `${f(A.reconCm3)} cm³`, b: `${f(B.reconCm3)} cm³` });
  const critA = A.structsHit.filter((s) => s.critical), critB = B.structsHit.filter((s) => s.critical);
  rows.push({
    label: 'Estruturas críticas atingidas',
    a: critA.length ? critA.map((s) => `${s.name} (${f(s.cm3, 2)})`).join(', ') : 'nenhuma',
    b: critB.length ? critB.map((s) => `${s.name} (${f(s.cm3, 2)})`).join(', ') : 'nenhuma',
    better: critA.length === critB.length ? undefined : critA.length < critB.length ? 'a' : 'b',
  });
  const other = (m: PlanMetrics) => m.structsHit.filter((s) => !s.critical).map((s) => `${s.name} (${f(s.cm3, 2)})`).join(', ') || '—';
  rows.push({ label: 'Outras estruturas removidas', a: other(A), b: other(B) });
  const labels = [...new Set([...A.extra.map((e) => e.label), ...B.extra.map((e) => e.label)])];
  for (const l of labels) rows.push({ label: l, a: A.extra.find((e) => e.label === l)?.value ?? '—', b: B.extra.find((e) => e.label === l)?.value ?? '—' });
  return rows;
}
