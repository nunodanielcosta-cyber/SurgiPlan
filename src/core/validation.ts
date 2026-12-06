/**
 * Validação com casos reais: compara as estruturas da aplicação (automáticas) com contornos de
 * referência (NIfTI de etiquetas feito por um especialista) — Dice, Jaccard, diferença de volume,
 * distância média de superfície, HD95 e desvio do centroide — e acumula os resultados por estrutura
 * ao longo dos casos.
 */
import { boundary, PointIndex, posOf, round, type Grid } from './hnCommon';
import type { Vec3 } from './volume';

export interface MaskMetrics {
  dice: number;
  jaccard: number;
  volA: number;
  volB: number;
  /** (A − B) / B em % */
  volDiffPct: number;
  /** distância média de superfície simétrica (mm) */
  msdMm: number;
  hd95Mm: number;
  centroidMm: number;
}

/** Métricas entre duas listas de voxels (A = aplicação, B = referência). */
export function compareVoxelSets(g: Grid, a: number[], b: number[]): MaskMetrics {
  const vx = g.spacing[0] * g.spacing[1] * g.spacing[2];
  const sa = new Set(a);
  let inter = 0;
  for (const i of b) if (sa.has(i)) inter++;
  const dice = a.length + b.length ? (2 * inter) / (a.length + b.length) : 1;
  const jac = a.length + b.length - inter ? inter / (a.length + b.length - inter) : 1;
  const ba = boundary(g, a).map((i) => posOf(g, i)), bb = boundary(g, b).map((i) => posOf(g, i));
  const sub = (pts: Vec3[], n = 4000) => (pts.length <= n ? pts : pts.filter((_, i) => i % Math.ceil(pts.length / n) === 0));
  const dists: number[] = [];
  if (ba.length && bb.length) {
    const ia = new PointIndex(ba, 5), ib = new PointIndex(bb, 5);
    for (const p of sub(ba)) dists.push(ib.nearest(p, 200)?.d ?? 200);
    for (const p of sub(bb)) dists.push(ia.nearest(p, 200)?.d ?? 200);
  }
  dists.sort((x, y) => x - y);
  const c = (v: number[]) => {
    const s: Vec3 = [0, 0, 0];
    for (const i of v) {
      const p = posOf(g, i);
      s[0] += p[0];
      s[1] += p[1];
      s[2] += p[2];
    }
    return s.map((x) => x / Math.max(1, v.length)) as Vec3;
  };
  const ca = c(a), cb = c(b);
  return {
    dice: round(dice, 3), jaccard: round(jac, 3), volA: round((a.length * vx) / 1000, 2), volB: round((b.length * vx) / 1000, 2),
    volDiffPct: b.length ? round((100 * (a.length - b.length)) / b.length, 1) : NaN,
    msdMm: dists.length ? round(dists.reduce((s, x) => s + x, 0) / dists.length, 2) : NaN,
    hd95Mm: dists.length ? round(dists[Math.min(dists.length - 1, Math.floor(0.95 * dists.length))], 2) : NaN,
    centroidMm: a.length && b.length ? round(Math.hypot(ca[0] - cb[0], ca[1] - cb[1], ca[2] - cb[2]), 2) : NaN,
  };
}

/** Palavras-chave para emparelhar nomes de referência (pt/en/TotalSegmentator) com as estruturas. */
const KEYS: [RegExp, RegExp][] = [
  [/cricoid/i, /cricoide/i],
  [/thyroid.?cart|cartilag.*tiroi|tiroide.*cartil/i, /cartilagem tiroide/i],
  [/hyoid|hioide/i, /hioide/i],
  [/thyroid.?gland|gl[aâ]ndula tiro|^thyroid$/i, /glândula tiroide/i],
  [/parotid.*(left|esq|_l\b)|par[oó]tida.*esq/i, /parótida esq/i],
  [/parotid.*(right|dta|dir|_r\b)|par[oó]tida.*(dta|dir)/i, /parótida dta/i],
  [/submandibular.*(left|esq)/i, /submandibular esq/i],
  [/submandibular.*(right|dta|dir)/i, /submandibular dta/i],
  [/mandib/i, /mandíbula/i],
  [/carotid.*(left|esq)|car[oó]tida.*esq/i, /carótida.*esq/i],
  [/carotid.*(right|dta|dir)|car[oó]tida.*(dta|dir)/i, /carótida.*dta/i],
  [/tumou?r|gtv|lesion|les[aã]o/i, /tumor/i],
  [/esophag|es[oó]fago/i, /esófago/i],
  [/trachea|traqueia/i, /traqueia/i],
];

/** Sugere a estrutura da aplicação para cada etiqueta de referência (pelo nome ou pelo maior overlap). */
export function suggestMapping(
  refNames: Map<number, string>,
  appNames: Map<number, string>,
  overlap?: (refLabel: number, appId: number) => number,
): Map<number, number | null> {
  const out = new Map<number, number | null>();
  for (const [lab, rn] of refNames) {
    let found: number | null = null;
    // nome igual
    for (const [id, an] of appNames) if (an.toLowerCase() === rn.toLowerCase()) found = id;
    if (found === null)
      for (const [re, appRe] of KEYS)
        if (re.test(rn)) {
          for (const [id, an] of appNames) if (appRe.test(an)) {
            found = id;
            break;
          }
          if (found !== null) break;
        }
    if (found === null && overlap) {
      let best = 0;
      for (const id of appNames.keys()) {
        const v = overlap(lab, id);
        if (v > best) {
          best = v;
          found = id;
        }
      }
      if (best < 0.1) found = null;
    }
    out.set(lab, found);
  }
  return out;
}

/** Lê nomes de etiquetas: ficheiro ITK-SNAP (.txt), JSON {"1":"nome"} ou CSV "1,nome". */
export function parseLabelNames(text: string): Map<number, string> {
  const out = new Map<number, string>();
  const t = text.trim();
  if (t.startsWith('{')) {
    const j = JSON.parse(t) as Record<string, string | { name?: string }>;
    for (const [k, v] of Object.entries(j)) {
      const n = Number(k);
      if (Number.isFinite(n) && n > 0) out.set(n, typeof v === 'string' ? v : v.name ?? String(k));
    }
    return out;
  }
  for (const line of t.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const q = line.match(/^\s*(\d+)\b.*?"([^"]+)"\s*$/); // ITK-SNAP: idx r g b a vis mesh "label"
    if (q) {
      if (+q[1] > 0) out.set(+q[1], q[2]);
      continue;
    }
    const c = line.split(/[,;\t]/);
    if (c.length >= 2 && /^\s*\d+\s*$/.test(c[0]) && +c[0] > 0) out.set(+c[0], c.slice(1).join(' ').trim());
  }
  return out;
}

export interface ValidationRow extends MaskMetrics {
  structure: string;
  refLabel: number;
}

export interface ValidationCase {
  date: string;
  rows: ValidationRow[];
}

/** Estatística por estrutura ao longo dos casos (média e mínimo do Dice, HD95 médio). */
export function validationSummary(cases: ValidationCase[]): { structure: string; n: number; diceMean: number; diceMin: number; hd95Mean: number; msdMean: number }[] {
  const by = new Map<string, ValidationRow[]>();
  for (const c of cases) for (const r of c.rows) {
    let a = by.get(r.structure);
    if (!a) by.set(r.structure, (a = []));
    a.push(r);
  }
  const avg = (a: number[]) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
  return [...by].map(([structure, rs]) => ({
    structure, n: rs.length, diceMean: round(avg(rs.map((r) => r.dice)), 3), diceMin: round(Math.min(...rs.map((r) => r.dice)), 3),
    hd95Mean: round(avg(rs.map((r) => r.hd95Mm).filter(Number.isFinite)), 2), msdMean: round(avg(rs.map((r) => r.msdMm).filter(Number.isFinite)), 2),
  })).sort((a, b) => a.structure.localeCompare(b.structure));
}

export function validationCSV(cases: ValidationCase[]): string {
  const head = ['data', 'estrutura', 'etiqueta_ref', 'dice', 'jaccard', 'vol_app_ml', 'vol_ref_ml', 'dif_vol_pct', 'msd_mm', 'hd95_mm', 'centroide_mm'];
  const lines = [head.join(';')];
  for (const c of cases)
    for (const r of c.rows)
      lines.push([c.date, `"${r.structure.replace(/"/g, "'")}"`, r.refLabel, r.dice, r.jaccard, r.volA, r.volB, r.volDiffPct, r.msdMm, r.hd95Mm, r.centroidMm].join(';'));
  return lines.join('\n');
}
