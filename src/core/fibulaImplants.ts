/**
 * Implantes guiados na fíbula já posicionada: posições ao longo dos segmentos (longe das osteotomias),
 * comprimento pelo diâmetro da fíbula (bicortical), eixo vertical, e o desnível («offset» vertical)
 * entre o topo da fíbula e a crista alveolar original / plano oclusal — que decide entre fíbula em
 * posição alta, «double-barrel» ou distração vertical.
 */
import type { Vec3 } from './volume';

export interface FibulaImplantPlan {
  implants: { p: Vec3; axis: Vec3; diameter: number; length: number; segment: number; gapMm: number | null; crownMm: number | null }[];
  boneHeightMm: number;
  meanGapMm: number | null;
  advice: string[];
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/**
 * @param joints junções dos segmentos na posição final (N+1)
 * @param radiusMm raio da fíbula
 * @param crestZ altura da crista alveolar original no ponto (x, y), ou null se não houver referência
 * @param occlusalZ altura do plano oclusal (dentes antagonistas) no ponto (x, y), opcional
 */
export function fibulaImplants(
  joints: Vec3[], radiusMm: number,
  crestZ: (x: number, y: number) => number | null,
  o: { spacingMm?: number; marginMm?: number; diameter?: number; occlusalZ?: (x: number, y: number) => number | null; max?: number } = {},
): FibulaImplantPlan {
  const spacing = o.spacingMm ?? 8, margin = o.marginMm ?? 7, dia = o.diameter ?? 4.1;
  const boneH = 2 * radiusMm;
  // comprimento: bicortical na altura da fíbula, deixando 1 mm; arredondado a 0,5 mm, 8–13 mm
  const L = Math.max(6, Math.min(13, Math.floor((boneH - 1) * 2) / 2));
  const implants: FibulaImplantPlan['implants'] = [];
  for (let s = 0; s + 1 < joints.length; s++) {
    const a = joints[s], b = joints[s + 1];
    const d = sub(b, a);
    const segLen = len(d);
    const usable = segLen - 2 * margin;
    if (usable < 0) continue;
    const n = Math.max(1, Math.floor(usable / spacing) + 1);
    const step = n > 1 ? usable / (n - 1) : 0;
    for (let q = 0; q < n; q++) {
      const t = (n > 1 ? margin + q * step : segLen / 2) / segLen;
      const c: Vec3 = [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];
      const top: Vec3 = [c[0], c[1], c[2] + radiusMm];
      const cz = crestZ(c[0], c[1]);
      const oz = o.occlusalZ?.(c[0], c[1]) ?? null;
      implants.push({
        p: top, axis: [0, 0, -1], diameter: dia, length: L, segment: s,
        gapMm: cz === null ? null : Math.round((cz - top[2]) * 10) / 10,
        crownMm: oz === null ? null : Math.round((oz - top[2]) * 10) / 10,
      });
    }
  }
  const max = o.max ?? 6;
  // espalha se houver demasiados: escolhe uniformemente
  let chosen = implants;
  if (implants.length > max) chosen = Array.from({ length: max }, (_, k) => implants[Math.round((k * (implants.length - 1)) / (max - 1))]);
  const gaps = chosen.map((i) => i.gapMm).filter((x): x is number => x !== null);
  const meanGap = gaps.length ? Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 10) / 10 : null;
  const advice: string[] = [];
  advice.push(`Altura óssea da fíbula ≈ ${Math.round(boneH)} mm → implantes de ${L} mm, bicorticais, espaçados ≥ ${spacing} mm e a ≥ ${margin} mm das osteotomias.`);
  if (meanGap !== null) {
    if (meanGap > 15) advice.push(`Desnível médio de ${meanGap} mm até à crista original: coroas muito longas (proporção coroa/implante desfavorável) — fíbula em «double-barrel», distração vertical ou posicionar a fíbula mais alta.`);
    else if (meanGap > 8) advice.push(`Desnível de ${meanGap} mm: subir a fíbula na placa (alinhar o bordo superior com a crista, não o inferior com a basal) ou aceitar prótese híbrida.`);
    else advice.push(`Desnível de ${meanGap} mm: compatível com prótese fixa sobre implantes.`);
  }
  const crowns = chosen.map((i) => i.crownMm).filter((x): x is number => x !== null);
  if (crowns.length && Math.max(...crowns) > 18) advice.push(`Espaço protético até ao plano oclusal até ${Math.max(...crowns)} mm.`);
  advice.push('Colocação imediata (na cirurgia) ou diferida (após RT: considerar oxigenoterapia hiperbárica e 12 meses).');
  return { implants: chosen, boneHeightMm: Math.round(boneH * 10) / 10, meanGapMm: meanGap, advice };
}

/**
 * Altura da crista original: topo (z máximo) das estruturas dadas (mandíbula/maxila) por coluna
 * (x, y), procurando o mais alto num raio de 4 mm. Devolve a função para `fibulaImplants`.
 */
export function crestHeight(g: { dims: [number, number, number]; spacing: Vec3; origin: Vec3 }, structs: Uint8Array | null, ids: Set<number>): (x: number, y: number) => number | null {
  const [nx, ny, nz] = g.dims, sp = g.spacing, or = g.origin;
  const top = new Float32Array(nx * ny).fill(NaN);
  if (structs && ids.size) {
    const sl = nx * ny;
    for (let k = nz - 1; k >= 0; k--) {
      const z = or[2] + k * sp[2];
      const base = k * sl;
      for (let c = 0; c < sl; c++) if (ids.has(structs[base + c]) && !(top[c] >= z)) top[c] = z;
    }
  }
  const r = Math.ceil(4 / sp[0]);
  return (x, y) => {
    const i0 = Math.round((x - or[0]) / sp[0]), j0 = Math.round((y - or[1]) / sp[1]);
    let best: number | null = null;
    for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      const i = i0 + di, j = j0 + dj;
      if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
      const z = top[i + j * nx];
      if (Number.isFinite(z) && (best === null || z > best)) best = z;
    }
    return best;
  };
}
