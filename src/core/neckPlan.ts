/**
 * Esvaziamento cervical guiado pelo subsítio: níveis a incluir de cada lado, tipo de esvaziamento,
 * estruturas a preservar e risco oculto por nível (literatura clássica: Shah, Candela, Byers; ajustado
 * por cN e por extensão à linha média). É uma proposta de discussão, não um protocolo.
 */
import type { HnSite } from './tnm';

export type NeckLevel = 'I' | 'Ia' | 'Ib' | 'IIa' | 'IIb' | 'III' | 'IV' | 'Va' | 'Vb' | 'VI' | 'VII' | 'RF' | 'parótida';

export interface NeckSidePlan {
  side: 'dta.' | 'esq.';
  role: 'ipsilateral' | 'contralateral';
  dissection: 'nenhum' | 'seletivo' | 'radical modificado' | 'radical' | 'central';
  levels: NeckLevel[];
  /** risco estimado de metástase oculta por nível (%), para cN0 */
  risk: Partial<Record<NeckLevel, number>>;
  preserve: string[];
  sacrifice: string[];
  reasons: string[];
}

export interface NeckInput {
  site: HnSite | 'parótida' | 'pele/couro cabeludo anterior' | 'pele/couro cabeludo posterior';
  t: string;
  /** cN de cada lado (número de gânglios suspeitos e se algum invade estruturas) */
  nodes: { side: 'dta.' | 'esq.' | 'mediano'; level: string; longAxisMm: number; invades?: ('XI' | 'VJI' | 'ECM' | 'carótida' | 'pele')[] }[];
  tumorSide: 'dta.' | 'esq.' | 'mediano';
  crossesMidline: boolean;
  doiMm?: number | null;
  /** subsítio fino (ex.: pavimento, língua, base da língua, supraglote) */
  subsite?: string;
}

const RISK: Record<string, Partial<Record<NeckLevel, number>>> = {
  'cavidade oral': { Ia: 8, Ib: 25, IIa: 30, IIb: 5, III: 15, IV: 5, Va: 1, Vb: 1 },
  orofaringe: { Ia: 1, Ib: 5, IIa: 55, IIb: 15, III: 25, IV: 10, Va: 3, Vb: 2, RF: 10 },
  hipofaringe: { Ib: 1, IIa: 60, IIb: 10, III: 40, IV: 20, Va: 4, VI: 15, RF: 15 },
  laringe: { Ib: 1, IIa: 35, IIb: 5, III: 30, IV: 15, Va: 2, VI: 10 },
  'seios perinasais': { Ib: 10, IIa: 15, III: 5, RF: 10 },
  nasofaringe: { IIa: 70, IIb: 60, III: 45, IV: 20, Va: 30, Vb: 10, RF: 70 },
  'glândulas salivares': { Ib: 10, IIa: 25, III: 15, IV: 5, Va: 3, parótida: 20 },
  parótida: { Ib: 5, IIa: 25, IIb: 10, III: 15, IV: 5, Va: 5, parótida: 20 },
  'tiroide (diferenciado)': { VI: 50, VII: 10, IIa: 15, III: 25, IV: 25, Vb: 10 },
  'pele/couro cabeludo anterior': { parótida: 30, Ib: 15, IIa: 25, III: 10, IV: 5 },
  'pele/couro cabeludo posterior': { IIb: 20, IIa: 20, III: 10, Va: 30, Vb: 15 },
};

function riskFor(site: NeckInput['site']): Partial<Record<NeckLevel, number>> {
  if (/orofaringe/.test(site)) return RISK.orofaringe;
  if (site === 'pele') return RISK['pele/couro cabeludo anterior'];
  return RISK[site] ?? {};
}

const levelOf = (s: string): NeckLevel | null => {
  const m = /(VII|VI|Vb|Va|V|IV|III|IIb|IIa|II|Ib|Ia|I|RF|retrof|par[óo]tid)/i.exec(s);
  if (!m) return null;
  const k = m[1];
  if (/retrof/i.test(k)) return 'RF';
  if (/par/i.test(k)) return 'parótida';
  if (k === 'V') return 'Va';
  if (k === 'II') return 'IIa';
  if (k === 'I') return 'Ib';
  return k as NeckLevel;
};

export function neckDissectionPlan(inp: NeckInput): { sides: NeckSidePlan[]; notes: string[] } {
  const { site } = inp;
  const notes: string[] = [];
  const risk = riskFor(site);
  const tN = /T4|T3/.test(inp.t) ? 2 : /T2/.test(inp.t) ? 1 : 0;
  const ipsi: ('dta.' | 'esq.')[] = inp.tumorSide === 'mediano' ? ['dta.', 'esq.'] : [inp.tumorSide];
  const sides: NeckSidePlan[] = [];
  for (const side of ['dta.', 'esq.'] as const) {
    const isIpsi = ipsi.includes(side);
    const nodes = inp.nodes.filter((n) => n.side === side);
    const pos = nodes.length > 0;
    const reasons: string[] = [];
    let levels: NeckLevel[] = [];
    let dissection: NeckSidePlan['dissection'] = 'nenhum';
    const elective = () => {
      if (site === 'cavidade oral') {
        const tongue = /língua/.test(inp.subsite ?? '');
        if (isIpsi && tongue) reasons.push('Língua: metástases saltadas no nível IV (Byers) — incluir IV.');
        const base: NeckLevel[] = tongue ? ['Ia', 'Ib', 'IIa', 'IIb', 'III', 'IV'] : ['Ia', 'Ib', 'IIa', 'IIb', 'III'];
        if (isIpsi && ((inp.doiMm ?? 0) > 4 || tN >= 1)) { reasons.push(`DOI ${inp.doiMm ?? '?'} mm / ${inp.t}: risco oculto > 20 %.`); return base; }
        if (!isIpsi && inp.crossesMidline) { reasons.push('Tumor atravessa/aproxima-se da linha média.'); return ['Ia', 'Ib', 'IIa', 'III'] as NeckLevel[]; }
        if (isIpsi) { reasons.push('DOI ≤ 4 mm: esvaziamento eletivo ou gânglio sentinela.'); return base.filter((l) => l !== 'IIb'); }
        return [];
      }
      if (/orofaringe/.test(site)) {
        if (isIpsi || inp.crossesMidline || /base|palato mole|parede posterior/i.test(inp.subsite ?? '')) {
          if (!isIpsi) reasons.push('Base da língua / palato mole / linha média: drenagem bilateral.');
          return ['IIa', 'IIb', 'III', 'IV'] as NeckLevel[];
        }
        return [];
      }
      if (site === 'laringe') {
        const supra = /supraglot/i.test(inp.subsite ?? '');
        if (supra) { reasons.push('Supraglote: drenagem bilateral rica.'); return ['IIa', 'III', 'IV'] as NeckLevel[]; }
        if (isIpsi && tN >= 2) { reasons.push('Glote T3–T4: II–IV eletivo; VI se subglote/transglótico.'); return ['IIa', 'III', 'IV', 'VI'] as NeckLevel[]; }
        if (isIpsi && tN === 1) reasons.push('Glote T1–T2: risco < 10 % — vigilância.');
        return [];
      }
      if (site === 'hipofaringe') {
        reasons.push('Hipofaringe: risco oculto alto, bilateral.');
        return ['IIa', 'III', 'IV', ...(isIpsi ? (['VI'] as NeckLevel[]) : [])] as NeckLevel[];
      }
      if (site === 'nasofaringe') { reasons.push('Nasofaringe: radioterapia cervical bilateral, não cirurgia eletiva.'); return []; }
      if (site === 'seios perinasais') {
        if (isIpsi && tN >= 2 && /maxil/i.test(inp.subsite ?? '')) { reasons.push('Carcinoma epidermoide do maxilar T3–T4: eletivo I–III a considerar.'); return ['Ib', 'IIa', 'III'] as NeckLevel[]; }
        return [];
      }
      if (site === 'parótida' || site === 'glândulas salivares') {
        if (isIpsi && tN >= 2) { reasons.push('Alto grau ou T3–T4: eletivo II–IV.'); return ['IIa', 'IIb', 'III', 'IV'] as NeckLevel[]; }
        return [];
      }
      if (site === 'tiroide (diferenciado)') {
        if (isIpsi && tN >= 2) { reasons.push('T3–T4: esvaziamento central profilático a considerar.'); dissection = 'central'; return ['VI'] as NeckLevel[]; }
        return [];
      }
      if (/pele/.test(site)) {
        if (isIpsi) reasons.push('Pele: gânglio sentinela se melanoma ≥ T1b ou CEC de alto risco.');
        return [];
      }
      return [];
    };
    if (pos) {
      // terapêutico
      if (site === 'tiroide (diferenciado)') {
        const lateral = nodes.some((n) => !/VI|VII/.test(n.level));
        levels = lateral ? ['IIa', 'IIb', 'III', 'IV', 'Vb', 'VI'] : ['VI'];
        dissection = lateral ? 'seletivo' : 'central';
        reasons.push(lateral ? 'N1b: esvaziamento lateral II–Vb + central.' : 'N1a: esvaziamento central (VI).');
      } else {
        levels = ['Ia', 'Ib', 'IIa', 'IIb', 'III', 'IV', 'Va', 'Vb'];
        dissection = 'radical modificado';
        if (/orofaringe|laringe|hipofaringe/.test(site) && !nodes.some((n) => /^I/.test(levelOf(n.level) ?? '') && /^I[ab]?$/.test(levelOf(n.level) ?? ''))) {
          levels = ['IIa', 'IIb', 'III', 'IV', 'Va', 'Vb'];
          if (site !== 'laringe' && nodes.some((n) => /IIa|II\b/.test(n.level))) levels.unshift('Ib');
        }
        reasons.push(`${nodes.length} gânglio(s) suspeito(s): esvaziamento terapêutico.`);
        if (nodes.length === 1 && Math.max(...nodes.map((n) => n.longAxisMm)) < 30 && !nodes.some((n) => n.invades?.length)) {
          dissection = 'seletivo';
          levels = levels.filter((l) => l !== 'Vb' && (l !== 'Va' || nodes.some((n) => /V/.test(n.level))));
          reasons.push('cN1 pequeno sem invasão: seletivo alargado pode bastar.');
        }
      }
      if (/hipofaringe|laringe/.test(site) && isIpsi && !levels.includes('VI')) levels.push('VI');
      if (/orofaringe|hipofaringe|nasofaringe/.test(site) && nodes.some((n) => /RF|retrof/i.test(n.level))) levels.push('RF');
    } else {
      levels = elective();
      if (levels.length && dissection === 'nenhum') dissection = 'seletivo';
    }
    // estruturas
    const inv = new Set(nodes.flatMap((n) => n.invades ?? []));
    const preserve: string[] = [], sacrifice: string[] = [];
    if (levels.length && dissection !== 'central') {
      const touchesV = levels.includes('IIb') || levels.includes('Va');
      for (const [k, label] of [['XI', 'Nervo espinhal acessório (XI)'], ['VJI', 'Veia jugular interna'], ['ECM', 'Esternocleidomastoideu']] as const) {
        if (inv.has(k)) sacrifice.push(`${label} — invadido pelo gânglio`);
        else if (k !== 'XI' || touchesV || levels.includes('IIa')) preserve.push(label);
      }
      if (levels.some((l) => l === 'Ib' || l === 'Ia')) preserve.push('Ramo marginal mandibular do VII (abaixo do bordo da mandíbula, por baixo da veia facial)', 'Nervos lingual e hipoglosso (nível I)');
      if (levels.includes('IV')) preserve.push(side === 'esq.' ? 'Canal torácico (nível IV esquerdo)' : 'Canal linfático direito (nível IV)', 'Nervo frénico e plexo braquial (sob a fáscia profunda)');
      if (levels.includes('IIa') || levels.includes('III')) preserve.push('Nervo vago e carótida', 'Plexo cervical sensitivo (quando possível)');
      if (inv.has('carótida')) sacrifice.push('Carótida envolvida: avaliar ressecabilidade (> 270° = T4b/irressecável na maioria)');
      if (inv.has('pele')) sacrifice.push('Pele sobre o gânglio (ENE): ressecar em bloco');
      if (sacrifice.length) dissection = sacrifice.some((s) => /XI|jugular|Esterno/.test(s)) && sacrifice.length >= 3 ? 'radical' : 'radical modificado';
    }
    if (dissection === 'central') preserve.push('Nervo laríngeo recorrente', 'Paratiroides (ou autotransplante)');
    const r: Partial<Record<NeckLevel, number>> = {};
    for (const l of levels) r[l] = Math.round((risk[l] ?? 0) * (pos ? 2 : 1) * (isIpsi ? 1 : 0.4));
    sides.push({ side, role: isIpsi ? 'ipsilateral' : 'contralateral', dissection: levels.length ? dissection : 'nenhum', levels, risk: r, preserve, sacrifice, reasons });
  }
  if (inp.nodes.some((n) => n.side === 'mediano')) notes.push('Há gânglios na linha média (Ia/VI): bilateral.');
  if (site === 'nasofaringe') notes.push('Cirurgia cervical na nasofaringe reserva-se a doença residual/recidiva após RT.');
  return { sides, notes };
}

/**
 * Converte a lista de níveis proposta em chaves do mapa 3D de níveis ('IIA dta.', 'IB esq.', 'IA',
 * 'VI', …). As chaves sem lado (IA, VI) servem os dois lados.
 */
export function levelKeys(sides: NeckSidePlan[], available: string[]): string[] {
  const out: string[] = [];
  for (const s of sides) for (const l of s.levels) {
    const L = l.toUpperCase();
    for (const a of available) {
      const m = /^(\S+)(?:\s+(dta\.|esq\.))?/.exec(a);
      if (!m || (m[2] && m[2] !== s.side)) continue;
      const k = m[1].toUpperCase();
      // nível exato, ou o mapa só tem o nível sem sub-nível (II ↔ IIA/IIB, V ↔ VA/VB)
      if (k === L || k === L.replace(/[AB]$/, '') || k.replace(/[AB]$/, '') === L) if (!out.includes(a)) out.push(a);
    }
  }
  return out;
}
