/**
 * Plano de via aérea para tiroide e orofaringe/cavidade oral: tamanho do tubo a partir do calibre
 * traqueal medido, técnica de intubação (acordado por fibroscopia quando a compressão é grande),
 * critérios de traqueotomia (pós-TORS, cavidade oral com reconstrução, bócio com traqueomalácia) e
 * risco de intubação difícil para a lista de verificação.
 */
import type { TracheaInfo } from './thyroid';

export interface AirwayPlanInput {
  region: 'tiroide' | 'orofaringe' | 'cavidade oral' | 'laringe' | 'outra';
  trachea?: TracheaInfo | null;
  /** retroesternal grau/posterior (bócio) */
  retrosternal?: { present: boolean; posteriorMediastinum: boolean; belowArch: boolean } | null;
  /** orofaringe: tumor (volume ml, lúmen mínimo da orofaringe mm², base da língua, bilateral) */
  oro?: { tumorMl: number; minLumenMm2?: number | null; baseOfTongue: boolean; bilateral: boolean; freeFlap?: boolean; priorRT?: boolean } | null;
  oral?: { segmental: boolean; freeFlap: boolean; bilateralNeck: boolean; floorOfMouthAnterior: boolean } | null;
  /** fatores clínicos */
  mallampati?: 1 | 2 | 3 | 4;
  mouthOpeningMm?: number;
  thyromentalMm?: number;
  neckRT?: boolean;
  stridor?: boolean;
  bmi?: number;
}

export interface AirwayPlan {
  tube: { idMm: number; odMm: number; note: string } | null;
  intubation: 'convencional' | 'videolaringoscópio' | 'fibroscopia acordado' | 'traqueotomia sob anestesia local';
  difficulty: 'baixo' | 'moderado' | 'alto';
  reasons: string[];
  tracheostomy: { recommended: 'sim' | 'considerar' | 'não'; why: string[] };
  extubation: string[];
  checklist: string[];
}

/** Diâmetro externo aproximado de um tubo endotraqueal com cuff (ID + 2,7 mm). */
export const tubeOD = (idMm: number) => Math.round((idMm + 2.7) * 10) / 10;

export function airwayPlan(a: AirwayPlanInput): AirwayPlan {
  const reasons: string[] = [];
  let score = 0;
  let tube: AirwayPlan['tube'] = null;
  const tr = a.trachea;
  if (tr) {
    const minD = Math.min(tr.minTransverseMm || 99, tr.minApMm || 99);
    // escolhe o maior ID cujo OD deixa ≥ 1 mm de folga no diâmetro mínimo, entre 5,0 e 8,0
    let id = 8;
    while (id > 5 && tubeOD(id) > minD - 1) id -= 0.5;
    tube = { idMm: id, odMm: tubeOD(id), note: `Diâmetro mínimo da traqueia ${Math.round(minD * 10) / 10} mm (z ${Math.round(tr.minAreaZ)}): tubo ID ${id.toFixed(1)} (OD ≈ ${tubeOD(id)} mm).` };
    if (id <= 6) tube.note += ' Ter tubos reforçados/microlaríngeos 5,0–6,0 e broncoscópio rígido.';
    if (tr.narrowingPct >= 50) { score += 3; reasons.push(`Compressão traqueal ${Math.round(tr.narrowingPct)} %.`); }
    else if (tr.narrowingPct >= 25) { score += 1; reasons.push(`Compressão traqueal ${Math.round(tr.narrowingPct)} %.`); }
    if (Math.abs(tr.maxDeviationMm) >= 10) { score += 1; reasons.push(`Desvio traqueal ${Math.round(Math.abs(tr.maxDeviationMm))} mm para a ${tr.deviationSide}.`); }
    if (tr.stenosisLengthMm >= 30) { score += 1; reasons.push(`Segmento estreitado longo (${Math.round(tr.stenosisLengthMm)} mm).`); }
  }
  if (a.retrosternal?.present) { score += a.retrosternal.posteriorMediastinum || a.retrosternal.belowArch ? 2 : 1; reasons.push('Bócio mergulhante' + (a.retrosternal.belowArch ? ' abaixo do arco aórtico' : '') + '.'); }
  if (a.oro) {
    if ((a.oro.minLumenMm2 ?? 999) < 100) { score += 3; reasons.push(`Lúmen orofaríngeo mínimo ${a.oro.minLumenMm2} mm².`); }
    else if (a.oro.tumorMl > 15 || a.oro.baseOfTongue) { score += 2; reasons.push(a.oro.baseOfTongue ? 'Tumor da base da língua (valécula/epiglote).' : `Tumor volumoso (${a.oro.tumorMl} ml).`); }
  }
  if (a.mallampati && a.mallampati >= 3) { score += 1; reasons.push(`Mallampati ${a.mallampati}.`); }
  if (a.mouthOpeningMm !== undefined && a.mouthOpeningMm < 30) { score += 2; reasons.push(`Abertura da boca ${a.mouthOpeningMm} mm (trismo).`); }
  if (a.thyromentalMm !== undefined && a.thyromentalMm < 60) { score += 1; reasons.push(`Distância tiromentoniana ${a.thyromentalMm} mm.`); }
  if (a.neckRT) { score += 1; reasons.push('Pescoço irradiado (rigidez).'); }
  if (a.stridor) { score += 3; reasons.push('Estridor.'); }
  if ((a.bmi ?? 0) >= 35) { score += 1; reasons.push(`IMC ${a.bmi}.`); }
  const difficulty: AirwayPlan['difficulty'] = score >= 4 ? 'alto' : score >= 2 ? 'moderado' : 'baixo';
  let intubation: AirwayPlan['intubation'] = difficulty === 'alto' ? 'fibroscopia acordado' : difficulty === 'moderado' ? 'videolaringoscópio' : 'convencional';
  if (a.stridor && (a.oro?.minLumenMm2 ?? 999) < 60) intubation = 'traqueotomia sob anestesia local';
  // traqueotomia
  const why: string[] = [];
  let rec: AirwayPlan['tracheostomy']['recommended'] = 'não';
  if (a.region === 'orofaringe' && a.oro) {
    const big = a.oro.tumorMl > 10 || a.oro.baseOfTongue;
    if (a.oro.freeFlap) { rec = 'sim'; why.push('Reconstrução com retalho livre na orofaringe.'); }
    else if (big && (a.oro.bilateral || a.oro.priorRT)) { rec = 'sim'; why.push('TORS extensa da base da língua' + (a.oro.bilateral ? ' bilateral' : '') + (a.oro.priorRT ? ' após RT' : '') + '.'); }
    else if (big || a.oro.priorRT) { rec = 'considerar'; why.push('TORS da base da língua / volumosa: edema nas 48 h; manter intubado ou traqueotomia.'); }
    else why.push('TORS limitada (amígdala/T1–T2): sem traqueotomia; vigiar hemorragia (dias 7–10).');
  }
  if (a.region === 'cavidade oral' && a.oral) {
    if (a.oral.segmental || a.oral.freeFlap || (a.oral.bilateralNeck && a.oral.floorOfMouthAnterior)) { rec = 'sim'; why.push([a.oral.segmental && 'mandibulectomia segmentar', a.oral.freeFlap && 'retalho livre', a.oral.bilateralNeck && a.oral.floorOfMouthAnterior && 'pavimento anterior com esvaziamento bilateral'].filter(Boolean).join(', ') + ' (escala de Cameron/TRACHY).'); }
    else why.push('Ressecção local sem retalho livre: geralmente dispensável.');
  }
  if (a.region === 'tiroide') {
    if (tr && tr.narrowingPct >= 50 && tr.stenosisLengthMm >= 30) { rec = 'considerar'; why.push('Compressão longa e grave: risco de traqueomalácia após a tiroidectomia (teste de colapso na extubação).'); }
    else why.push('Tiroidectomia: traqueotomia raramente necessária; confirmar a mobilidade das cordas no fim.');
  }
  const extubation: string[] = [];
  if (a.region === 'tiroide') extubation.push('Laringoscopia/monitorização do nervo antes de extubar; extubação com trocador de tubo se compressão grave.');
  if (a.region === 'orofaringe' && rec !== 'sim') extubation.push('Extubação diferida (24–48 h) se edema; corticoide.');
  if (difficulty !== 'baixo') extubation.push('Plano de reintubação: videolaringoscópio + fibroscópio + kit de cricotirotomia na sala.');
  const checklist = [
    `Risco de intubação difícil: ${difficulty}${reasons.length ? ' — ' + reasons.join(' ') : ''}`,
    `Técnica: ${intubation}${tube ? `; ${tube.note}` : ''}`,
    `Traqueotomia: ${rec}${why.length ? ' — ' + why[0] : ''}`,
  ];
  return { tube, intubation, difficulty, reasons, tracheostomy: { recommended: rec, why }, extubation, checklist };
}
