/**
 * Seguimento oncológico: calendário de consultas e imagem (NCCN cabeça e pescoço) e comparação
 * automática entre exames (gânglios e tumor/leito) guardados por código do doente.
 */
import type { Vec3 } from './volume';

export interface FollowUpItem { date: string; what: string; kind: 'consulta' | 'imagem' | 'análise' }

const addMonths = (d: Date, m: number) => {
  const x = new Date(d.getTime());
  x.setMonth(x.getMonth() + m);
  return x;
};
const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * @param endOfTreatment data do fim do tratamento (cirurgia ou fim da RT)
 */
export function followUpSchedule(endOfTreatment: string, o: { site?: string; rt?: boolean; neckRT?: boolean; smoker?: boolean; hpv?: boolean } = {}): FollowUpItem[] {
  const t0 = new Date(endOfTreatment + 'T12:00:00');
  if (Number.isNaN(t0.getTime())) throw new Error('Data inválida.');
  const out: FollowUpItem[] = [];
  // consultas: ano 1 cada 2 meses, ano 2 cada 3, anos 3–5 cada 6, depois anual
  for (let m = 2; m <= 12; m += 2) out.push({ date: iso(addMonths(t0, m)), what: 'Consulta + nasofibrolaringoscopia', kind: 'consulta' });
  for (let m = 15; m <= 24; m += 3) out.push({ date: iso(addMonths(t0, m)), what: 'Consulta + nasofibrolaringoscopia', kind: 'consulta' });
  for (let m = 30; m <= 60; m += 6) out.push({ date: iso(addMonths(t0, m)), what: 'Consulta', kind: 'consulta' });
  for (let y = 6; y <= 10; y++) out.push({ date: iso(addMonths(t0, 12 * y)), what: 'Consulta anual', kind: 'consulta' });
  // imagem
  if (o.rt) out.push({ date: iso(addMonths(t0, 3)), what: 'PET-TC (≥ 12 semanas após a RT) — resposta; negativo dispensa esvaziamento de consolidação', kind: 'imagem' });
  else out.push({ date: iso(addMonths(t0, 3)), what: 'TAC/RM de base pós-operatória (referência para comparar)', kind: 'imagem' });
  for (const m of [6, 12, 18, 24]) out.push({ date: iso(addMonths(t0, m)), what: 'TAC ou RM da cabeça e pescoço (se sintomas ou doença de alto risco)', kind: 'imagem' });
  if (o.smoker) for (const y of [1, 2, 3, 4, 5]) out.push({ date: iso(addMonths(t0, 12 * y)), what: 'TAC do tórax de baixa dose (fumador)', kind: 'imagem' });
  if (o.neckRT ?? o.rt) for (const m of [6, 12, 24, 36, 48, 60]) out.push({ date: iso(addMonths(t0, m)), what: 'TSH (hipotiroidismo pós-RT)', kind: 'análise' });
  if (/oral|cavidade|orofaringe/i.test(o.site ?? '') && (o.rt || o.neckRT)) out.push({ date: iso(addMonths(t0, 6)), what: 'Avaliação dentária / prevenção de osteorradionecrose', kind: 'consulta' });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export interface ExamSnapshot {
  date: string;
  nodes: { center: Vec3; shortAxisMm: number; volumeMm3: number; level: string }[];
  tumorMl: number | null;
}

export interface NodeChange {
  level: string;
  status: 'novo' | 'estável' | 'aumentou' | 'diminuiu' | 'desapareceu';
  before: number | null;
  after: number | null;
  deltaMm: number | null;
}

/** Compara dois exames: emparelha gânglios pelo centro (≤ 12 mm). Aumento ≥ 5 mm ou ≥ 20 % no eixo curto = progressão. */
export function compareExams(prev: ExamSnapshot, cur: ExamSnapshot): { nodes: NodeChange[]; tumorPct: number | null; verdict: 'estável' | 'resposta' | 'suspeita de progressão'; lines: string[] } {
  const used = new Set<number>();
  const nodes: NodeChange[] = [];
  for (const c of cur.nodes) {
    let best = -1, bd = 12;
    prev.nodes.forEach((p, k) => {
      if (used.has(k)) return;
      const d = Math.hypot(p.center[0] - c.center[0], p.center[1] - c.center[1], p.center[2] - c.center[2]);
      if (d < bd) { bd = d; best = k; }
    });
    if (best < 0) {
      nodes.push({ level: c.level, status: 'novo', before: null, after: c.shortAxisMm, deltaMm: null });
      continue;
    }
    used.add(best);
    const p = prev.nodes[best];
    const dl = Math.round((c.shortAxisMm - p.shortAxisMm) * 10) / 10;
    const rel = p.shortAxisMm ? dl / p.shortAxisMm : 0;
    const status: NodeChange['status'] = dl >= 5 || (rel >= 0.2 && dl >= 2) ? 'aumentou' : dl <= -3 || rel <= -0.3 ? 'diminuiu' : 'estável';
    nodes.push({ level: c.level, status, before: p.shortAxisMm, after: c.shortAxisMm, deltaMm: dl });
  }
  prev.nodes.forEach((p, k) => {
    if (!used.has(k)) nodes.push({ level: p.level, status: 'desapareceu', before: p.shortAxisMm, after: null, deltaMm: null });
  });
  const tumorPct = prev.tumorMl && cur.tumorMl !== null ? Math.round(((cur.tumorMl - prev.tumorMl) / prev.tumorMl) * 100) : null;
  const prog = nodes.some((n) => n.status === 'aumentou' || (n.status === 'novo' && (n.after ?? 0) >= 10)) || (tumorPct !== null && tumorPct >= 20);
  const resp = !prog && (nodes.some((n) => n.status === 'diminuiu' || n.status === 'desapareceu') || (tumorPct !== null && tumorPct <= -30));
  const verdict = prog ? 'suspeita de progressão' : resp ? 'resposta' : 'estável';
  const lines = [
    `${prev.date} → ${cur.date}: ${verdict}.`,
    ...nodes.filter((n) => n.status !== 'estável').map((n) => `Gânglio nível ${n.level}: ${n.status}${n.before !== null && n.after !== null ? ` (${n.before} → ${n.after} mm)` : n.after !== null ? ` (${n.after} mm)` : ''}.`),
  ];
  if (tumorPct !== null) lines.push(`Tumor/leito: ${tumorPct > 0 ? '+' : ''}${tumorPct} % (${prev.tumorMl} → ${cur.tumorMl} ml).`);
  return { nodes, tumorPct, verdict, lines };
}

export const FOLLOWUP_KEY = 'surgiplan-seguimento-v1';
export type FollowUpStore = Record<string, ExamSnapshot[]>;

export function loadFollowUp(storage: Pick<Storage, 'getItem'> | null = globalThis.localStorage ?? null): FollowUpStore {
  try {
    const r = JSON.parse(storage?.getItem(FOLLOWUP_KEY) ?? '{}');
    return r && typeof r === 'object' && !Array.isArray(r) ? r : {};
  } catch {
    return {};
  }
}
export function saveFollowUp(s: FollowUpStore, storage: Pick<Storage, 'setItem'> | null = globalThis.localStorage ?? null) {
  try {
    storage?.setItem(FOLLOWUP_KEY, JSON.stringify(s));
  } catch {
    /* sem armazenamento */
  }
}
