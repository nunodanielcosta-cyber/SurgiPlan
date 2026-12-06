/**
 * Registo de resultados por região (tiroide, parótida, orofaringe/TORS, seios, cavidade oral, pele,
 * base do crânio, osso temporal) com os campos de cada uma e estatísticas automáticas, incluindo a
 * concordância do TNM/plano sugerido com o resultado patológico/real. Fica no navegador (sem dados
 * identificáveis: só um código).
 */
import { tnmAgreement } from './tnm';
import { parseNodesByLevel } from './neckPostop';

export type OutcomeRegion = 'tiroide' | 'parótida' | 'orofaringe' | 'seios' | 'cavidade oral' | 'pele' | 'base do crânio' | 'osso temporal' | 'esvaziamento cervical';
export const OUTCOME_REGIONS: OutcomeRegion[] = ['tiroide', 'parótida', 'orofaringe', 'seios', 'cavidade oral', 'pele', 'base do crânio', 'osso temporal', 'esvaziamento cervical'];

export type FieldKind = 'select' | 'number' | 'check' | 'text';
export interface OutcomeField { key: string; label: string; kind: FieldKind; options?: string[] }

const MARGIN: OutcomeField = { key: 'margin', label: 'Margens', kind: 'select', options: ['', 'livres (≥ 5 mm)', 'próximas (1–5 mm)', 'positivas'] };
const HB: OutcomeField = { key: 'hb', label: 'Nervo facial (House-Brackmann)', kind: 'select', options: ['', 'I', 'II', 'III', 'IV', 'V', 'VI'] };
const HB12: OutcomeField = { key: 'hb12', label: 'House-Brackmann aos 12 meses', kind: 'select', options: ['', 'I', 'II', 'III', 'IV', 'V', 'VI'] };

export const REGION_FIELDS: Record<OutcomeRegion, OutcomeField[]> = {
  tiroide: [
    { key: 'rln', label: 'Paralisia recorrente', kind: 'select', options: ['', 'não', 'transitória', 'definitiva (> 6 meses)'] },
    { key: 'rlnBilat', label: 'Bilateral', kind: 'check' },
    { key: 'hypoca', label: 'Hipocalcemia', kind: 'select', options: ['', 'não', 'transitória', 'definitiva (> 6 meses)'] },
    { key: 'pthDay1', label: 'PTH no 1.º dia (pg/ml)', kind: 'number' },
    { key: 'hematoma', label: 'Hematoma com reintervenção', kind: 'check' },
    { key: 'approachUsed', label: 'Abordagem usada', kind: 'select', options: ['', 'cervical', 'esternotomia/manubriotomia'] },
    MARGIN,
  ],
  parótida: [HB, HB12, { key: 'frey', label: 'Síndrome de Frey', kind: 'check' }, { key: 'fistula', label: 'Sialocelo/fístula', kind: 'check' }, { key: 'capsule', label: 'Rotura da cápsula', kind: 'check' }, MARGIN],
  orofaringe: [
    { key: 'bleed', label: 'Hemorragia pós-TORS', kind: 'select', options: ['', 'não', 'menor (conservador)', 'major (bloco/embolização)'] },
    { key: 'bleedDay', label: 'Dia da hemorragia', kind: 'number' },
    { key: 'trach', label: 'Traqueotomia', kind: 'check' },
    { key: 'peg', label: 'Gastrostomia > 3 meses', kind: 'check' },
    MARGIN,
  ],
  seios: [{ key: 'csf', label: 'Fístula de LCR', kind: 'check' }, { key: 'orbit', label: 'Complicação orbitária', kind: 'check' }, { key: 'diplopia', label: 'Diplopia', kind: 'check' }, MARGIN],
  'cavidade oral': [
    { key: 'pdoi', label: 'DOI patológica (mm)', kind: 'number' },
    { key: 'mandUsed', label: 'Mandibulectomia feita', kind: 'select', options: ['', 'nenhuma', 'marginal', 'segmentar'] },
    { key: 'boneInv', label: 'Invasão óssea na peça', kind: 'select', options: ['', 'não', 'cortical', 'medular'] },
    { key: 'flapLoss', label: 'Perda do retalho', kind: 'select', options: ['', 'não', 'parcial', 'total'] },
    { key: 'occultN', label: 'Metástase oculta no esvaziamento', kind: 'check' },
    MARGIN,
  ],
  pele: [{ key: 'reexc', label: 'Reexcisão', kind: 'check' }, { key: 'slnPos', label: 'Gânglio sentinela positivo', kind: 'check' }, { key: 'flapNec', label: 'Necrose do retalho', kind: 'check' }, MARGIN],
  'base do crânio': [{ key: 'csf', label: 'Fístula de LCR', kind: 'check' }, { key: 'cn', label: 'Défice de pares cranianos novo', kind: 'text' }, { key: 'ica', label: 'Lesão da carótida', kind: 'check' }, MARGIN],
  'esvaziamento cervical': [
    { key: 'side', label: 'Lado', kind: 'select', options: ['', 'dta.', 'esq.', 'bilateral'] },
    { key: 'levelsDone', label: 'Níveis esvaziados', kind: 'text' },
    { key: 'nodesByLevel', label: 'Gânglios por nível (ex.: IIa 1/12; III 0/8)', kind: 'text' },
    { key: 'ene', label: 'ENE na peça', kind: 'check' },
    { key: 'xiDeficit', label: 'Défice do XI (ombro)', kind: 'check' },
    { key: 'chyle', label: 'Fístula quilosa', kind: 'check' },
  ],
  'osso temporal': [HB, HB12, { key: 'csf', label: 'Fístula de LCR', kind: 'check' }, { key: 'resUsed', label: 'Ressecção feita', kind: 'select', options: ['', 'LTBR', 'STBR', 'TTBR'] }, MARGIN],
};

export interface OutcomeRecord {
  id: string;
  date: string;
  region: OutcomeRegion;
  code: string;
  values: Record<string, string | number | boolean>;
  suggested: { t: string; n: string; stage: string; plan?: string; risk?: Record<string, number> };
  actual: { t?: string; n?: string; stage?: string; plan?: string };
}

export const OUTCOME_KEY = 'surgiplan-resultados-v1';

export function loadOutcomes(storage: Pick<Storage, 'getItem'> | null = globalThis.localStorage ?? null): OutcomeRecord[] {
  try {
    const r = JSON.parse(storage?.getItem(OUTCOME_KEY) ?? '[]');
    return Array.isArray(r) ? r : [];
  } catch {
    return [];
  }
}
export function saveOutcomes(rows: OutcomeRecord[], storage: Pick<Storage, 'setItem'> | null = globalThis.localStorage ?? null) {
  try {
    storage?.setItem(OUTCOME_KEY, JSON.stringify(rows));
  } catch {
    /* armazenamento indisponível */
  }
}

const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : null);

export interface OutcomeStats {
  n: number;
  byRegion: Record<string, number>;
  margins: { n: number; positive: number | null; close: number | null };
  facial: { n: number; hb12Good: number | null; immediateGood: number | null };
  rln: { n: number; transient: number | null; permanent: number | null };
  hypoca: { n: number; transient: number | null; permanent: number | null };
  torsBleed: { n: number; any: number | null; major: number | null };
  planMatch: { n: number; pct: number | null };
  tnm: { n: number; t: number | null; N: number | null; stage: number | null };
  /** metástase oculta/positiva por nível: doentes com ≥ 1 gânglio positivo / doentes com o nível esvaziado, e risco previsto médio */
  levels: { level: string; positive: number; dissected: number; pct: number; predictedPct: number | null }[];
  lines: string[];
}

export function outcomeStats(rows: OutcomeRecord[]): OutcomeStats {
  const byRegion: Record<string, number> = {};
  for (const r of rows) byRegion[r.region] = (byRegion[r.region] ?? 0) + 1;
  const m = rows.filter((r) => r.values.margin);
  const hb = rows.filter((r) => r.values.hb);
  const hb12 = rows.filter((r) => r.values.hb12);
  const ty = rows.filter((r) => r.region === 'tiroide');
  const rl = ty.filter((r) => r.values.rln);
  const hc = ty.filter((r) => r.values.hypoca);
  const op = rows.filter((r) => r.region === 'orofaringe' && r.values.bleed);
  const pm = rows.filter((r) => r.actual.plan && r.suggested.plan);
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const planOk = pm.filter((r) => norm(r.actual.plan!).includes(norm(r.suggested.plan!).split(' ')[0]) || norm(r.suggested.plan!).includes(norm(r.actual.plan!)));
  const tnm = tnmAgreement(rows.map((r) => ({ suggested: r.suggested, actual: r.actual })));
  const s: OutcomeStats = {
    n: rows.length,
    byRegion,
    margins: { n: m.length, positive: pct(m.filter((r) => r.values.margin === 'positivas').length, m.length), close: pct(m.filter((r) => /próximas/.test(String(r.values.margin))).length, m.length) },
    facial: { n: hb.length, immediateGood: pct(hb.filter((r) => /^(I|II)$/.test(String(r.values.hb))).length, hb.length), hb12Good: pct(hb12.filter((r) => /^(I|II)$/.test(String(r.values.hb12))).length, hb12.length) },
    rln: { n: rl.length, transient: pct(rl.filter((r) => r.values.rln === 'transitória').length, rl.length), permanent: pct(rl.filter((r) => /definitiva/.test(String(r.values.rln))).length, rl.length) },
    hypoca: { n: hc.length, transient: pct(hc.filter((r) => r.values.hypoca === 'transitória').length, hc.length), permanent: pct(hc.filter((r) => /definitiva/.test(String(r.values.hypoca))).length, hc.length) },
    torsBleed: { n: op.length, any: pct(op.filter((r) => r.values.bleed !== 'não').length, op.length), major: pct(op.filter((r) => /major/.test(String(r.values.bleed))).length, op.length) },
    planMatch: { n: pm.length, pct: pct(planOk.length, pm.length) },
    tnm: { n: tnm.n, t: tnm.t, N: tnm.N, stage: tnm.stage },
    levels: [],
    lines: [],
  };
  const lv = new Map<string, { positive: number; dissected: number; pred: number[] }>();
  for (const r of rows) {
    if (!r.values.nodesByLevel) continue;
    for (const [k, v] of Object.entries(parseNodesByLevel(String(r.values.nodesByLevel)))) {
      const e = lv.get(k) ?? { positive: 0, dissected: 0, pred: [] };
      e.dissected++;
      if (v.pos > 0) e.positive++;
      const p = r.suggested.risk ? Object.entries(r.suggested.risk).find(([l]) => l.toUpperCase() === k)?.[1] : undefined;
      if (p !== undefined) e.pred.push(p);
      lv.set(k, e);
    }
  }
  const order = ['IA', 'IB', 'I', 'IIA', 'IIB', 'II', 'III', 'IV', 'VA', 'VB', 'V', 'VI', 'VII'];
  s.levels = [...lv].map(([level, e]) => ({ level, positive: e.positive, dissected: e.dissected, pct: Math.round((100 * e.positive) / e.dissected), predictedPct: e.pred.length ? Math.round(e.pred.reduce((a, b) => a + b, 0) / e.pred.length) : null }))
    .sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
  const L = s.lines;
  L.push(`${s.n} registo(s): ` + Object.entries(byRegion).map(([k, v]) => `${k} ${v}`).join(', '));
  if (s.margins.n) L.push(`Margens: positivas ${s.margins.positive} %, próximas ${s.margins.close} % (n = ${s.margins.n}).`);
  if (s.facial.n) L.push(`Nervo facial HB I–II: ${s.facial.immediateGood} % imediato` + (hb12.length ? `, ${s.facial.hb12Good} % aos 12 meses` : '') + ` (n = ${s.facial.n}).`);
  if (s.rln.n) L.push(`Paralisia recorrente: transitória ${s.rln.transient} %, definitiva ${s.rln.permanent} % (n = ${s.rln.n}).`);
  if (s.hypoca.n) L.push(`Hipocalcemia: transitória ${s.hypoca.transient} %, definitiva ${s.hypoca.permanent} % (n = ${s.hypoca.n}).`);
  if (s.torsBleed.n) L.push(`Hemorragia pós-TORS: ${s.torsBleed.any} % (major ${s.torsBleed.major} %; n = ${s.torsBleed.n}).`);
  if (s.tnm.t !== null || s.tnm.N !== null) L.push(`Concordância do TNM sugerido: T ${s.tnm.t ?? '—'} %, N ${s.tnm.N ?? '—'} %, estádio ${s.tnm.stage ?? '—'} %.`);
  if (s.levels.length) L.push('Gânglios positivos por nível: ' + s.levels.map((l) => `${l.level} ${l.positive}/${l.dissected} (${l.pct} %${l.predictedPct !== null ? `; previsto ${l.predictedPct} %` : ''})`).join(' · ') + '.');
  if (s.planMatch.n) L.push(`Plano sugerido = plano feito: ${s.planMatch.pct} % (n = ${s.planMatch.n}).`);
  return s;
}

export function outcomesCSV(rows: OutcomeRecord[]): string {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r.values)))];
  const head = ['data', 'região', 'código', 'T sugerido', 'N sugerido', 'estádio sugerido', 'plano sugerido', 'T real', 'N real', 'estádio real', 'plano feito', ...keys];
  const esc = (v: unknown) => {
    const s = v === undefined || v === null ? '' : String(v);
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = rows.map((r) => [r.date, r.region, r.code, r.suggested.t, r.suggested.n, r.suggested.stage, r.suggested.plan ?? '', r.actual.t, r.actual.n, r.actual.stage, r.actual.plan, ...keys.map((k) => r.values[k])].map(esc).join(';'));
  return [head.join(';'), ...lines].join('\n');
}
