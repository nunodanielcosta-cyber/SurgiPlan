/**
 * Reconstrução microvascular avançada: ordena os retalhos livres (ALT, antebraço radial, escápula,
 * fíbula, DCIA, grande dorsal, reto, MSAP) para o defeito medido e calcula a geometria do pedículo até
 * aos vasos recetores (comprimento necessário vs disponível, folga, necessidade de enxerto venoso).
 */
import { FREE_FLAPS, pedicleNeeded, type DefectAnalysis, type FreeFlap, type RecipientVessel } from './reconstruction';

export interface FlapScore {
  flap: FreeFlap;
  score: number;
  fits: string[];
  issues: string[];
  /** comprimento de pedículo necessário até à melhor artéria/veia (mm) */
  pedicleNeedMm: number | null;
  pedicleSpareMm: number | null;
  paddle: { lengthMm: number; widthMm: number } | null;
  boneMm: number | null;
}

export interface FlapPlanOptions {
  bmi?: number;
  peripheralVascularDisease?: boolean;
  priorNeckRT?: boolean;
  wantImplants?: boolean;
  /** espessura subcutânea na coxa (mm), se medida */
  thighFatMm?: number;
  /** trajeto do pedículo já medido (mm, ver pedicleGeometry): usa-se em vez da distância simples */
  pathMm?: number | null;
}

/** Dimensões da ilha cutânea: o defeito de pele/mucosa + 10 % para edema e curvatura. */
function paddleFor(d: DefectAnalysis): { lengthMm: number; widthMm: number } | null {
  const area = d.skinAreaCm2 + d.mucosaAreaCm2;
  if (area < 1) return null;
  const L = Math.max(d.skinLengthMm, Math.sqrt(area * 100) * 1.3);
  const W = Math.max(d.skinWidthMm, (area * 100) / L);
  return { lengthMm: Math.round(L * 1.1), widthMm: Math.round(W * 1.1) };
}

export function rankFreeFlaps(d: DefectAnalysis, vessels: RecipientVessel[], o: FlapPlanOptions = {}): FlapScore[] {
  const art = vessels.find((v) => v.kind === 'artéria');
  const vein = vessels.find((v) => v.kind === 'veia');
  const far = Math.max(art?.distMm ?? 0, vein?.distMm ?? 0);
  // a mesma regra que pedicleGeometry: trajeto + 20 mm de folga para a ansa
  const need = o.pathMm != null ? Math.round(o.pathMm + 20) : art || vein ? Math.round(pedicleNeeded(far)) : null;
  const paddle = paddleFor(d);
  const boneMm = d.boneVolumeCm3 > 1 ? Math.round(d.boneLengthMm) : null;
  const out: FlapScore[] = [];
  for (const f of FREE_FLAPS) {
    let s = 50;
    const fits: string[] = [], issues: string[] = [];
    // osso
    if (boneMm) {
      if (!f.bone) { s -= 60; issues.push('Defeito ósseo: este retalho não leva osso.'); }
      else {
        const max = Number(/até (\d+)/.exec(f.bone)?.[1] ?? 0) * 10;
        if (max && boneMm > max) { s -= 30; issues.push(`Osso necessário ${boneMm} mm > ${max} mm disponíveis.`); }
        else { s += 25; fits.push(`Osso: ${boneMm} mm (até ${max} mm).`); }
        if (f.key === 'fibula') { s += 10; if (o.wantImplants) { s += 5; fits.push('Bicortical: implantes.'); } }
        if (f.key === 'dcia' && o.wantImplants) { s += 8; fits.push('Altura óssea ótima para implantes.'); }
        if (f.key === 'rfff') { s -= 15; issues.push('Rádio: só segmentos curtos/finos (risco de fratura).'); }
        if (f.key === 'scapula' && o.peripheralVascularDisease) { s += 20; fits.push('Escápula: sem dependência dos vasos das pernas.'); }
      }
    } else if (f.bone && f.key !== 'scapula' && f.key !== 'rfff') { s -= 15; issues.push('Sem defeito ósseo: osso desnecessário.'); }
    if (o.peripheralVascularDisease && (f.key === 'fibula' || f.key === 'msap')) { s -= 40; issues.push('Doença arterial periférica: evitar retalhos da perna.'); }
    // volume
    const v = d.volumeCm3 - d.boneVolumeCm3;
    if (v < f.bulk[0] * 0.6) { s -= 15; issues.push(`Volume do defeito (${Math.round(v)} cm³) abaixo do típico (${f.bulk[0]}–${f.bulk[1]}): pode ficar volumoso.`); }
    else if (v > f.bulk[1] * 1.2) { s -= 25; issues.push(`Volume do defeito (${Math.round(v)} cm³) acima do típico (≤ ${f.bulk[1]}).`); }
    else { s += 15; fits.push(`Volume adequado (${Math.round(v)} cm³; ${f.bulk[0]}–${f.bulk[1]}).`); }
    if (f.key === 'alt' && ((o.bmi ?? 25) > 32 || (o.thighFatMm ?? 0) > 25)) { s -= 15; issues.push('IMC/gordura da coxa elevada: ALT espesso (considerar adelgaçamento ou MSAP/radial).'); }
    // ilha
    if (paddle) {
      const m = /até (\d+)\s*×\s*(\d+)/.exec(f.paddle);
      if (m) {
        const W = Number(m[1]) * 10, L = Number(m[2]) * 10;
        if (paddle.widthMm > W || paddle.lengthMm > L) { s -= 20; issues.push(`Ilha ${paddle.lengthMm}×${paddle.widthMm} mm maior que o máximo (${L}×${W}).`); }
        else fits.push(`Ilha ${paddle.lengthMm}×${paddle.widthMm} mm cabe (${L}×${W}).`);
        if (f.key === 'alt' && paddle.widthMm > 80) issues.push('Largura > 8 cm: a dadora precisa de enxerto.');
      } else if (/pouco fiável/.test(f.paddle)) { s -= 10; issues.push('Ilha cutânea pouco fiável.'); }
      if (d.throughAndThrough) { if (/scapula|alt|ldf|ram/.test(f.key)) { s += 8; fits.push('Através-e-através: ilhas múltiplas/quimérico.'); } else issues.push('Defeito através-e-através: precisa de 2 ilhas.'); }
    }
    // pedículo
    let spare: number | null = null;
    if (need !== null) {
      spare = f.pedicleMm - need;
      if (spare < 0) {
        // a fíbula ganha pedículo com dissecção subperióstea distal (sacrifica osso proximal)
        s -= Math.min(40, f.key === 'fibula' ? -spare / 2 : -spare);
        issues.push(`Pedículo ${f.pedicleMm} mm < ${need} mm necessários: ` + (f.key === 'fibula' ? 'alongar (subperiósteo distal), enxerto venoso ou outro recetor.' : 'enxerto venoso ou outro recetor.'));
      }
      else if (spare < 15) { s -= 5; issues.push(`Pedículo justo (folga ${spare} mm).`); }
      else { s += 10; fits.push(`Pedículo ${f.pedicleMm} mm (folga ${spare} mm).`); }
    }
    if (o.priorNeckRT && f.pedicleMm >= 100) { s += 5; fits.push('Pescoço irradiado: pedículo longo chega a vasos fora do campo (transversa do pescoço).'); }
    out.push({ flap: f, score: Math.round(s), fits, issues, pedicleNeedMm: need, pedicleSpareMm: spare, paddle, boneMm });
  }
  return out.sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------- vasos recetores
export interface RankedRecipient extends RecipientVessel {
  score: number;
  anastomosis: 'termino-terminal' | 'termino-lateral';
  note: string;
}

/**
 * Ordena os vasos recetores: ramos da carótida externa (facial, tiroideia superior, lingual, temporal
 * superficial) e veias do tronco tirolinguofacial / jugular externa primeiro; a carótida (comum ou
 * sem especificação) e a jugular interna só termino-lateral. No pescoço irradiado ou já esvaziado,
 * os vasos fora do campo (cervical transversa, temporal superficial, cefálica) sobem.
 */
export function rankRecipients(vessels: RecipientVessel[], o: { priorRT?: boolean; vesselDepletedNeck?: boolean } = {}): RankedRecipient[] {
  const out: RankedRecipient[] = [];
  for (const v of vessels) {
    const n = v.name.toLowerCase();
    let score = 100 - Math.min(80, v.distMm / 2);
    let anastomosis: RankedRecipient['anastomosis'] = 'termino-terminal';
    let note = '';
    const outside = /cervical transversa|temporal superficial|cef[áa]lica|toracoacromial|mam[áa]ria interna/.test(n);
    if (v.kind === 'artéria') {
      if (/facial|tiroideia superior|tir[óo]ideia superior|lingual|carótida externa|occipital|temporal superficial|cervical transversa/.test(n)) {
        score += 30;
        note = 'Ramo da carótida externa: calibre e fluxo adequados.';
      } else if (/carótida/.test(n)) {
        score -= 35;
        anastomosis = 'termino-lateral';
        note = 'Carótida comum/sem ramo identificado: só termino-lateral — procurar um ramo da carótida externa.';
      }
    } else {
      if (/jugular externa|tirolinguofacial|facial|tiroideia|retromandibular|cef[áa]lica/.test(n)) {
        score += 25;
        note = 'Veia de bom calibre para termino-terminal.';
      } else if (/jugular interna/.test(n)) {
        score += 10;
        anastomosis = 'termino-lateral';
        note = 'Jugular interna: termino-lateral (ou um ramo do tronco tirolinguofacial).';
      }
    }
    if ((o.priorRT || o.vesselDepletedNeck) && outside) {
      score += 35;
      note += ' Fora do campo irradiado/esvaziado.';
    } else if (o.priorRT && !outside) score -= 10;
    out.push({ ...v, score: Math.round(score), anastomosis, note: note.trim() });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Geometria do pedículo para mostrar no 3D: segmento do centro do defeito ao vaso recetor. */
export function pedicleGeometry(defectCentroid: [number, number, number], vesselPoint: [number, number, number], pedicleMm: number) {
  const straight = Math.hypot(vesselPoint[0] - defectCentroid[0], vesselPoint[1] - defectCentroid[1], vesselPoint[2] - defectCentroid[2]);
  // trajeto real ≈ 1,2 × linha reta (contorna a mandíbula / passa por túnel)
  const path = Math.round(straight * 1.2);
  return { straightMm: Math.round(straight), pathMm: path, spareMm: Math.round(pedicleMm - path - 20), ok: pedicleMm >= path + 20 };
}
