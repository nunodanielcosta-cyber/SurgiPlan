/**
 * Incerteza esperada das medições, a partir da resolução do exame e da grelha de trabalho.
 * Modelo simples e conservador: cada fronteira de um objeto segmentado fica definida a ± meio
 * voxel efetivo; o voxel efetivo é o maior entre o voxel de trabalho, o píxel e a espessura de
 * corte da aquisição. Uma distância entre duas fronteiras tem então ± 1 voxel efetivo.
 */
export interface AccuracyInput {
  /** espaçamento da grelha de trabalho (mm) */
  workSpacing: [number, number, number];
  /** píxel da aquisição (mm), se conhecido */
  pixelMm?: number;
  /** distância entre cortes da aquisição (mm), se conhecida */
  sliceMm?: number;
  /** imagens sem escala real (JPEG/PNG) */
  nonDicom?: boolean;
}

export interface Accuracy {
  /** voxel efetivo (mm) */
  effMm: number;
  /** incerteza de uma distância (mm) */
  distanceMm: number;
  nonDicom: boolean;
}

/** Distância entre cortes a partir das posições (mediana das diferenças, ignora repetições). */
export function sliceSpacingFromPositions(z: number[]): number | undefined {
  const s = [...new Set(z.map((v) => Math.round(v * 1000) / 1000))].sort((a, b) => a - b);
  if (s.length < 2) return undefined;
  const d = s.slice(1).map((v, i) => v - s[i]).sort((a, b) => a - b);
  return d[Math.floor(d.length / 2)];
}

export function accuracy(a: AccuracyInput): Accuracy {
  const eff = Math.max(...a.workSpacing, a.pixelMm ?? 0, a.sliceMm ?? 0);
  return { effMm: eff, distanceMm: eff, nonDicom: !!a.nonDicom };
}

/**
 * Incerteza relativa do volume de uma estrutura (fração): ± meio voxel efetivo em toda a
 * superfície de uma esfera com o mesmo volume → dV/V ≈ 3·(h/2)/r.
 */
export function volumeUncertainty(volumeMm3: number, acc: Accuracy): number {
  if (!(volumeMm3 > 0)) return 0;
  const r = Math.cbrt((3 * volumeMm3) / (4 * Math.PI));
  return Math.min(1, (1.5 * acc.effMm) / r);
}
