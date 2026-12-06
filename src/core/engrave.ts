/**
 * Gravação de texto nos guias impressos: fonte de traços (dígitos e algumas letras) numa grelha 4×6;
 * o texto é escavado na face exterior do guia (legível na impressão, sem arestas soltas).
 */
export type Seg2 = [number, number, number, number];

// traços de cada carácter numa célula de 4 (largura) × 6 (altura), origem no canto inferior esquerdo
const GLYPHS: Record<string, Seg2[]> = {
  '0': [[0, 0, 4, 0], [4, 0, 4, 6], [4, 6, 0, 6], [0, 6, 0, 0], [0, 0, 4, 6]],
  '1': [[2, 0, 2, 6], [2, 6, 1, 5], [1, 0, 3, 0]],
  '2': [[0, 6, 4, 6], [4, 6, 4, 3], [4, 3, 0, 3], [0, 3, 0, 0], [0, 0, 4, 0]],
  '3': [[0, 6, 4, 6], [4, 6, 4, 0], [4, 0, 0, 0], [1, 3, 4, 3]],
  '4': [[0, 6, 0, 3], [0, 3, 4, 3], [4, 6, 4, 0]],
  '5': [[4, 6, 0, 6], [0, 6, 0, 3], [0, 3, 4, 3], [4, 3, 4, 0], [4, 0, 0, 0]],
  '6': [[4, 6, 0, 6], [0, 6, 0, 0], [0, 0, 4, 0], [4, 0, 4, 3], [4, 3, 0, 3]],
  '7': [[0, 6, 4, 6], [4, 6, 1, 0]],
  '8': [[0, 0, 4, 0], [4, 0, 4, 6], [4, 6, 0, 6], [0, 6, 0, 0], [0, 3, 4, 3]],
  '9': [[4, 3, 0, 3], [0, 3, 0, 6], [0, 6, 4, 6], [4, 6, 4, 0], [4, 0, 0, 0]],
  P: [[0, 0, 0, 6], [0, 6, 4, 6], [4, 6, 4, 3], [4, 3, 0, 3]],
  D: [[0, 0, 0, 6], [0, 6, 3, 6], [3, 6, 4, 5], [4, 5, 4, 1], [4, 1, 3, 0], [3, 0, 0, 0]],
  E: [[4, 0, 0, 0], [0, 0, 0, 6], [0, 6, 4, 6], [0, 3, 3, 3]],
  S: [[4, 6, 0, 6], [0, 6, 0, 3], [0, 3, 4, 3], [4, 3, 4, 0], [4, 0, 0, 0]],
  M: [[0, 0, 0, 6], [0, 6, 2, 3], [2, 3, 4, 6], [4, 6, 4, 0]],
  F: [[0, 0, 0, 6], [0, 6, 4, 6], [0, 3, 3, 3]],
  '-': [[1, 3, 3, 3]],
  '>': [[0, 6, 4, 3], [4, 3, 0, 0]],
};

/**
 * Segmentos 2D do texto, centrado na origem; `height` em mm. O eixo u é a direção da escrita, v para cima.
 */
export function textStrokes(text: string, height: number): Seg2[] {
  const s = height / 6, adv = 6 * s;
  const chars = [...text.toUpperCase()];
  const W = chars.length * adv - 2 * s;
  const out: Seg2[] = [];
  chars.forEach((ch, i) => {
    const g = GLYPHS[ch];
    if (!g) return;
    const x0 = -W / 2 + i * adv, y0 = -height / 2;
    for (const [a, b, c, d] of g) out.push([x0 + a * s, y0 + b * s, x0 + c * s, y0 + d * s]);
  });
  return out;
}

/** Distância de (u, v) ao traço mais próximo. */
export function strokeDistance(strokes: Seg2[], u: number, v: number): number {
  let best = Infinity;
  for (const [x0, y0, x1, y1] of strokes) {
    const dx = x1 - x0, dy = y1 - y0;
    const L2 = dx * dx + dy * dy;
    let t = L2 > 0 ? ((u - x0) * dx + (v - y0) * dy) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(x0 + t * dx - u, y0 + t * dy - v);
    if (d < best) best = d;
  }
  return best;
}

/** Largura (mm) do texto. */
export function textWidth(text: string, height: number): number {
  return [...text].length * height - height / 3;
}
