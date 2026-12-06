/**
 * TNM 8.ª edição (AJCC/UICC) — sugestão de N clínico a partir das adenopatias detetadas e do estádio
 * por localização. É uma SUGESTÃO para a reunião: o estadiamento final é clínico/patológico.
 */

export type HnSite = 'cavidade oral' | 'orofaringe p16+' | 'orofaringe p16−' | 'hipofaringe' | 'laringe' | 'seios perinasais' | 'nasofaringe' | 'glândulas salivares' | 'tiroide (diferenciado)' | 'pele';

export const HN_SITES: HnSite[] = ['cavidade oral', 'orofaringe p16+', 'orofaringe p16−', 'hipofaringe', 'laringe', 'seios perinasais', 'nasofaringe', 'glândulas salivares', 'tiroide (diferenciado)', 'pele'];

export interface TnmNode {
  /** maior dimensão (mm) */
  longAxisMm: number;
  side: 'dta.' | 'esq.' | 'mediano';
  level: string;
  /** extensão extraganglionar clínica/radiológica (contornos infiltrativos, invasão de pele/músculo) */
  ene?: boolean;
}

export interface TnmResult {
  t: string;
  n: string;
  m: string;
  stage: string;
  why: string[];
  caveats: string[];
}

/** N clínico. `tumorSide` é o lado do primário (para ipsi/contralateral). */
export function clinicalN(site: HnSite, nodes: TnmNode[], tumorSide: 'dta.' | 'esq.' | 'mediano', o: { age?: number } = {}): { n: string; why: string[] } {
  const why: string[] = [];
  if (!nodes.length) return { n: 'N0', why: ['Sem adenopatias suspeitas confirmadas.'] };
  const max = Math.max(...nodes.map((n) => n.longAxisMm));
  const ene = nodes.some((n) => n.ene);
  const contra = tumorSide !== 'mediano' && nodes.some((n) => n.side !== 'mediano' && n.side !== tumorSide);
  const bilat = nodes.some((n) => n.side === 'dta.') && nodes.some((n) => n.side === 'esq.');
  const lab = `${nodes.length} gânglio(s), maior ${Math.round(max)} mm`;
  if (site === 'tiroide (diferenciado)') {
    const central = nodes.every((n) => /VI|VII/.test(n.level));
    why.push(lab + (central ? ', só no compartimento central (VI/VII)' : ', compartimento lateral'));
    return { n: central ? 'N1a' : 'N1b', why };
  }
  if (site === 'nasofaringe') {
    const low = nodes.some((n) => /IV|Vb|V\b/.test(n.level) && !/Va/.test(n.level));
    if (max > 60 || low) { why.push(max > 60 ? `> 6 cm (${Math.round(max)} mm).` : 'Abaixo do bordo inferior da cricoide (níveis IV/Vb).'); return { n: 'N3', why }; }
    if (bilat || contra) { why.push('Bilateral, ≤ 6 cm, acima da cricoide.'); return { n: 'N2', why }; }
    why.push('Unilateral ≤ 6 cm (ou retrofaríngeo).');
    return { n: 'N1', why };
  }
  if (site === 'orofaringe p16+') {
    if (max > 60) { why.push(`> 6 cm (${Math.round(max)} mm).`); return { n: 'N3', why }; }
    if (bilat || contra) { why.push('Contralateral ou bilateral, ≤ 6 cm.'); return { n: 'N2', why }; }
    why.push(`Ipsilateral ≤ 6 cm (${lab}).`);
    return { n: 'N1', why };
  }
  void o;
  // não-HPV (cavidade oral, orofaringe p16−, laringe, hipofaringe, seios, salivares, pele)
  if (ene) { why.push('Extensão extraganglionar clínica.'); return { n: 'N3b', why }; }
  if (max > 60) { why.push(`> 6 cm (${Math.round(max)} mm), sem ENE.`); return { n: 'N3a', why }; }
  if (bilat || contra) { why.push('Contralateral ou bilateral, ≤ 6 cm, sem ENE.'); return { n: 'N2c', why }; }
  if (nodes.length > 1) { why.push(`Múltiplos ipsilaterais ≤ 6 cm (${lab}).`); return { n: 'N2b', why }; }
  if (max > 30) { why.push(`Único ipsilateral 3–6 cm (${Math.round(max)} mm).`); return { n: 'N2a', why }; }
  why.push(`Único ipsilateral ≤ 3 cm (${Math.round(max)} mm), sem ENE.`);
  return { n: 'N1', why };
}

const tNum = (t: string) => (/T4b/.test(t) ? 4.5 : /T4/.test(t) ? 4 : /T3/.test(t) ? 3 : /T2/.test(t) ? 2 : /T1/.test(t) ? 1 : /Tis/.test(t) ? 0 : 0);

/** Grupo de estádio por localização. */
export function stageGroup(site: HnSite, t: string, n: string, m = 'M0', o: { age?: number } = {}): string {
  if (/M1/.test(m)) return site === 'orofaringe p16+' ? 'IV' : site === 'tiroide (diferenciado)' ? ((o.age ?? 60) < 55 ? 'II' : 'IVB') : 'IVC';
  const T = tNum(t);
  if (site === 'orofaringe p16+') {
    // clínico (cTNM) AJCC 8
    if (T >= 4 || n === 'N3') return 'III';
    if (n === 'N2' || T === 3) return 'II';
    return 'I';
  }
  if (site === 'tiroide (diferenciado)') {
    if ((o.age ?? 60) < 55) return 'I';
    if (T >= 4.5) return 'IVA';
    if (T >= 4) return 'III';
    if (/N1/.test(n) || T === 3) return 'II';
    return 'I';
  }
  if (site === 'nasofaringe') {
    if (T >= 4 || n === 'N3') return 'IVA';
    if (T === 3 || n === 'N2') return 'III';
    if (T === 2 || n === 'N1') return 'II';
    return 'I';
  }
  if (/N3/.test(n) || T === 4.5) return 'IVB';
  if (T === 4 || /N2/.test(n)) return 'IVA';
  if (T === 3 || n === 'N1') return 'III';
  if (T === 2) return 'II';
  if (T === 1) return 'I';
  return '0';
}

export function tnmSuggestion(site: HnSite, t: string, nodes: TnmNode[], tumorSide: 'dta.' | 'esq.' | 'mediano', o: { m?: string; age?: number } = {}): TnmResult {
  const { n, why } = clinicalN(site, nodes, tumorSide, o);
  const m = o.m ?? 'M0';
  const stage = stageGroup(site, t, n, m, o);
  const caveats: string[] = [];
  if (site !== 'tiroide (diferenciado)' && site !== 'orofaringe p16+' && site !== 'nasofaringe') caveats.push('ENE clínica (pele, músculo, nervo, fixação) promove a N3b: confirmar no exame físico.');
  if (site === 'orofaringe p16+') caveats.push('cN do HPV+ não usa ENE; o pN usa o número de gânglios (≤ 4 → pN1).');
  if (nodes.some((x) => x.longAxisMm < 10)) caveats.push('Há gânglios < 1 cm marcados como suspeitos: confirmar (necrose, PET, citologia).');
  caveats.push('M avalia-se com TAC do tórax / PET; aqui assume-se M0 salvo indicação.');
  return { t, n, m, stage, why, caveats };
}

/** Concordância entre o TNM sugerido e o registado no pós-operatório (patológico). */
export function tnmAgreement(rows: { suggested: { t: string; n: string; stage: string }; actual: { t?: string; n?: string; stage?: string } }[]) {
  const pct = (k: 't' | 'n' | 'stage') => {
    const r = rows.filter((x) => x.actual[k]);
    if (!r.length) return null;
    const norm = (s: string) => s.replace(/^[cpy]+/, '').toUpperCase();
    return Math.round((100 * r.filter((x) => norm(x.suggested[k]) === norm(x.actual[k]!)).length) / r.length);
  };
  return { n: rows.length, t: pct('t'), N: pct('n'), stage: pct('stage') };
}
