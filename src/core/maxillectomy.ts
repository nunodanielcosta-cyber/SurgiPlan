/**
 * Maxilectomia: classificação de Brown (2010) do defeito simulado e escolha da reconstrução; decisão
 * de preservar ou exenterar a órbita; área do pavimento da órbita a reconstruir.
 *
 * Vertical: I sem comunicação oroantral · II maxilectomia baixa (pavimento da órbita intacto) · III com
 * o pavimento/anexos da órbita, globo preservado · IV com exenteração da órbita · V orbitomaxilar (sem
 * palato) · VI nasomaxilar. Horizontal: a só palato · b ≤ metade unilateral · c ≤ metade bilateral ou
 * anterior transversal · d > metade.
 */
import { LABEL_BONE } from './labels';
import { centroid, idsMatching, posOf, round, voxelsOf, type RegionInput } from './hnCommon';
import type { Diff } from './edits';

export type BrownVertical = 'I' | 'II' | 'III' | 'IV' | 'V' | 'VI';
export type BrownHorizontal = 'a' | 'b' | 'c' | 'd' | '';

export interface MaxillectomyReport {
  vertical: BrownVertical;
  horizontal: BrownHorizontal;
  label: string;
  palateRemovedPct: number;
  palateSides: { dta: number; esq: number };
  crossesMidline: boolean;
  orbitalFloorCm2: number;
  globeRemoved: boolean;
  boneRemovedCm3: number;
  reconstruction: { first: string; alternatives: string[]; why: string };
  orbitFloor: string | null;
  notes: string[];
}

export function brownReconstruction(v: BrownVertical, h: BrownHorizontal): MaxillectomyReport['reconstruction'] {
  if (v === 'I') return { first: 'Encerramento local / retalho de bola de Bichat ou palatino', alternatives: ['Obturador se dentado'], why: 'Sem comunicação oroantral relevante.' };
  if (v === 'II') {
    if (h === 'a' || h === 'b') return { first: 'Antebraço radial (ou obturador)', alternatives: ['Obturador dentossuportado', 'Retalho de temporal'], why: 'Defeito baixo unilateral: tecido fino fecha o palato; obturador válido se há dentes de suporte.' };
    return { first: 'Fíbula (ou DCIA com oblíquo interno)', alternatives: ['Escápula com a ponta', 'Antebraço radial osteocutâneo'], why: 'Arcada anterior/bilateral: o suporte ósseo evita o colapso do lábio e permite implantes.' };
  }
  if (v === 'III') return { first: 'Escápula com a ponta (pavimento + arcada) ou DCIA com oblíquo interno', alternatives: ['Fíbula + rede de titânio no pavimento', 'Temporal + enxerto ósseo'], why: 'Sem suporte do pavimento a órbita desce (enoftalmia/diplopia): reconstrução rígida do pavimento.' };
  if (v === 'IV') return { first: 'Retalho volumoso: ALT ou reto abdominal', alternatives: ['Grande dorsal', 'Escápula quimérica (osso + grande dorsal)'], why: 'Cavidade orbitomaxilar grande: obliterar e separar da cavidade oral/nasal; prótese orbitária mais tarde.' };
  if (v === 'V') return { first: 'Temporal ou ALT/reto para obliterar a órbita', alternatives: ['Prótese orbitária com implantes zigomáticos'], why: 'Sem palato envolvido: o objetivo é obliterar a órbita e separar a fossa craniana.' };
  return { first: 'Antebraço radial osteocutâneo / enxerto ósseo + retalho fino', alternatives: ['Retalho frontal paramediano para a pele do nariz'], why: 'Defeito nasomaxilar: suporte do dorso/parede lateral do nariz.' };
}

/** Defeito de maxilectomia a partir das alterações do plano (osso removido). */
/** Referências: frente da mandíbula, altura do palato (topo da mandíbula + 16 mm) e dos globos. */
export function maxillaRefs(inp: Pick<RegionInput, 'vol' | 'structs' | 'names'>): { yFront: number; palateZ: number; globeZ: number } {
  const g = inp.vol;
  const mand = voxelsOf(inp.structs, idsMatching(inp.names, /^mandíbula|mandible/i)).filter((_, q) => q % 3 === 0).map((i) => posOf(g, i));
  const yFront = mand.length ? Math.min(...mand.map((p) => p[1])) : -88;
  const mandTop = mand.length ? Math.max(...mand.filter((p) => p[1] < yFront + 20).map((p) => p[2])) : -40;
  const palateZ = mandTop + 16;
  const globes = voxelsOf(inp.structs, idsMatching(inp.names, /globo|eye/i)).map((i) => posOf(g, i));
  const globeZ = globes.length ? centroid(globes.filter((_, q) => q % 5 === 0))[2] : palateZ + 44;
  return { yFront, palateZ, globeZ };
}

export function maxillectomyFromDiffs(inp: RegionInput, diffs: Diff[], o: { exenteration?: boolean } = {}): MaxillectomyReport {
  const { vol: g, labels, structs, names, midX } = inp;
  const sp = g.spacing;
  const removed = new Map<number, number>(); // índice → rótulo original
  for (const d of diffs) for (let k = 0; k < d.indices.length; k++) {
    const i = d.indices[k];
    if (!removed.has(i)) removed.set(i, d.before[k]);
  }
  const boneRm = [...removed].filter(([, b]) => b === LABEL_BONE).map(([i]) => i);
  if (boneRm.length < 10) throw new Error('As ressecções do plano não removem osso da maxila.');
  const { yFront, palateZ, globeZ } = maxillaRefs(inp);
  const inPalate = (p: number[]) => p[2] >= palateZ - 6 && p[2] <= palateZ + 9 && p[1] < yFront + 50 && Math.abs(p[0] - midX) < 40;
  const inFloor = (p: number[]) => p[2] >= globeZ - 24 && p[2] <= globeZ - 6 && Math.abs(p[0] - midX) > 8 && Math.abs(p[0] - midX) < 48 && p[1] < yFront + 45;
  // palato pré-operatório: osso na banda (labels atuais + removidos)
  let palDta = 0, palEsq = 0, rmDta = 0, rmEsq = 0;
  const [nx, ny, nz] = g.dims;
  const kLo = Math.max(0, Math.floor((palateZ - 6 - g.origin[2]) / sp[2])), kHi = Math.min(nz - 1, Math.ceil((palateZ + 9 - g.origin[2]) / sp[2]));
  for (let k = kLo; k <= kHi; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const id = i + nx * (j + ny * k);
    const was = removed.has(id) ? removed.get(id)! : labels[id];
    if (was !== LABEL_BONE) continue;
    const p = posOf(g, id);
    if (!inPalate(p)) continue;
    const right = p[0] < midX;
    if (right) palDta++;
    else palEsq++;
    if (removed.has(id)) {
      if (right) rmDta++;
      else rmEsq++;
    }
  }
  const palTot = palDta + palEsq || 1;
  const palPct = Math.round((100 * (rmDta + rmEsq)) / palTot);
  const sides = { dta: Math.round((100 * rmDta) / (palDta || 1)), esq: Math.round((100 * rmEsq) / (palEsq || 1)) };
  const crosses = sides.dta >= 10 && sides.esq >= 10;
  // pavimento da órbita: área projetada (x,y) do osso removido na banda
  const floorCols = new Set<string>();
  for (const i of boneRm) {
    const p = posOf(g, i);
    if (inFloor(p)) floorCols.add(`${Math.round((p[0] - g.origin[0]) / sp[0])},${Math.round((p[1] - g.origin[1]) / sp[1])}`);
  }
  const floorCm2 = round((floorCols.size * sp[0] * sp[1]) / 100, 1);
  // globo removido?
  let globeRemoved = !!o.exenteration;
  const gi = voxelsOf(structs, idsMatching(names, /globo|eye/i));
  if (!globeRemoved && gi.length) {
    const rm = gi.filter((i) => removed.has(i)).length;
    globeRemoved = rm > 0.3 * (gi.length / 2);
  }
  // osso removido perto da linha média acima do palato (nasomaxilar)
  const nasal = boneRm.filter((i) => {
    const p = posOf(g, i);
    return Math.abs(p[0] - midX) < 14 && p[2] > palateZ + 9;
  }).length;
  let vertical: BrownVertical;
  const palate = palPct >= 5;
  const floor = floorCm2 >= 1;
  if (globeRemoved) vertical = palate ? 'IV' : 'V';
  else if (floor) vertical = palate ? 'III' : 'V';
  else if (palate) vertical = 'II';
  else if (nasal > 30) vertical = 'VI';
  else vertical = 'I';
  let horizontal: BrownHorizontal = '';
  if (palate) {
    if (palPct > 50) horizontal = 'd';
    else if (crosses) horizontal = 'c';
    else horizontal = 'b';
  }
  const notes: string[] = [];
  let orbitFloor: string | null = null;
  if (floor && !globeRemoved) {
    orbitFloor = floorCm2 > 2
      ? `Pavimento da órbita removido em ≈ ${floorCm2} cm² (> 2 cm²): reconstrução rígida (rede de titânio pré-moldada no espelho do lado são, ou osso vascularizado) e cobertura com tecido vascularizado.`
      : `Pavimento removido em ≈ ${floorCm2} cm²: rede/placa reabsorvível ou enxerto pode bastar.`;
  }
  if (vertical === 'II' && horizontal === 'b') notes.push('Com dentes de suporte do lado oposto, o obturador é alternativa válida (reabilitação rápida, vigilância da cavidade).');
  if (crosses) notes.push('Atravessa a linha média: perda do suporte da pré-maxila e do lábio — favorece reconstrução óssea.');
  const label = `Classe ${vertical}${horizontal}`;
  return {
    vertical, horizontal, label, palateRemovedPct: palPct, palateSides: sides, crossesMidline: crosses, orbitalFloorCm2: floorCm2, globeRemoved,
    boneRemovedCm3: round((boneRm.length * sp[0] * sp[1] * sp[2]) / 1000, 1), reconstruction: brownReconstruction(vertical, horizontal), orbitFloor, notes,
  };
}

export interface OrbitInput {
  /** da análise dos seios (grau da órbita) ou do exame/RM */
  boneErosionOnly?: boolean;
  periorbitaInvaded?: boolean;
  fatInvadedPct?: number;
  extraocularMuscle?: boolean;
  apex?: boolean;
  globe?: boolean;
  visionPreserved?: boolean;
  histology?: 'CEC' | 'adenoide cístico' | 'adenocarcinoma' | 'melanoma' | 'outro';
}

/** Preservar ou exenterar a órbita (critérios correntes: periórbita, gordura, músculos, ápex, globo). */
export function orbitDecision(f: OrbitInput): { decision: 'preservar' | 'exenterar' | 'discutir'; why: string[] } {
  const why: string[] = [];
  if (f.globe || f.extraocularMuscle || f.apex || (f.fatInvadedPct ?? 0) > 20) {
    if (f.globe) why.push('Invasão do globo.');
    if (f.extraocularMuscle) why.push('Invasão dos músculos extraoculares.');
    if (f.apex) why.push('Invasão do ápex orbitário.');
    if ((f.fatInvadedPct ?? 0) > 20) why.push(`Gordura orbitária invadida (${f.fatInvadedPct} %).`);
    if (f.apex) why.push('Ápex invadido: a exenteração raramente dá margem livre — considerar se o objetivo é curativo.');
    return { decision: 'exenterar', why };
  }
  if (f.periorbitaInvaded) {
    why.push('Periórbita invadida focalmente sem gordura/músculo: ressecar a periórbita com margem e preservar o globo (congelação).');
    if (f.visionPreserved === false) why.push('Visão já perdida: exenteração aceitável para margem.');
    return { decision: f.visionPreserved === false ? 'exenterar' : 'discutir', why };
  }
  why.push(f.boneErosionOnly ? 'Só erosão da parede óssea, periórbita intacta: preservar a órbita (remover a parede e reconstruir o pavimento).' : 'Sem invasão orbitária: preservar.');
  if (f.histology === 'adenoide cístico') why.push('Adenoide cístico: rever o V2/V1 e o ápex na RM (disseminação perineural).');
  return { decision: 'preservar', why };
}
