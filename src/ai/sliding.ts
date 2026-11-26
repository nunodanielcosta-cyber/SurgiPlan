/**
 * Inferência por janela deslizante 3D, equivalente à do nnU-Net v2:
 *  - passos uniformes com sobreposição (step = fração do patch)
 *  - ponderação gaussiana (σ = patch/8) das logits de cada janela
 *  - argmax da soma ponderada (a normalização pelo peso total não altera o argmax)
 * Para limitar a memória, as logits são acumuladas por "fatias" em z: quando uma linha de janelas
 * termina, os planos que já não serão cobertos são finalizados (argmax) e libertados.
 */
export type Dims3 = [number, number, number]; // (z, y, x)

/** Posições iniciais das janelas num eixo (nnU-Net compute_steps_for_sliding_window). */
export function computeSteps(size: number, patch: number, stepFraction: number): number[] {
  if (size <= patch) return [0];
  const target = patch * stepFraction;
  const n = Math.ceil((size - patch) / target) + 1;
  const actual = (size - patch) / (n - 1);
  return Array.from({ length: n }, (_, i) => Math.round(actual * i));
}

/** Mapa de importância gaussiano (máximo 1, mínimo > 0). */
export function gaussianImportance(p: Dims3, sigmaScale = 1 / 8): Float32Array {
  const [pz, py, px] = p;
  const g = new Float32Array(pz * py * px);
  const s = [pz * sigmaScale, py * sigmaScale, px * sigmaScale];
  const c = [(pz - 1) / 2, (py - 1) / 2, (px - 1) / 2];
  let mx = 0;
  let q = 0;
  for (let z = 0; z < pz; z++)
    for (let y = 0; y < py; y++)
      for (let x = 0; x < px; x++, q++) {
        const v = Math.exp(-((z - c[0]) ** 2) / (2 * s[0] ** 2) - ((y - c[1]) ** 2) / (2 * s[1] ** 2) - ((x - c[2]) ** 2) / (2 * s[2] ** 2));
        g[q] = v;
        if (v > mx) mx = v;
      }
  let mn = Infinity;
  for (let i = 0; i < g.length; i++) {
    g[i] /= mx;
    if (g[i] > 0 && g[i] < mn) mn = g[i];
  }
  for (let i = 0; i < g.length; i++) if (g[i] === 0) g[i] = mn;
  return g;
}

export interface SlidingOptions {
  patch: Dims3;
  stepFraction: number;
  numClasses: number;
  /** recebe o patch (1×1×pz×py×px) e devolve as logits (1×C×pz×py×px) */
  predict: (patch: Float32Array) => Promise<Float32Array>;
  onProgress?: (done: number, total: number) => void;
  /** permite cancelar entre janelas */
  shouldStop?: () => boolean;
  /** valor de enchimento (já normalizado) quando a imagem é menor que o patch */
  padValue?: number;
}

export function windowCount(dims: Dims3, patch: Dims3, stepFraction: number): number {
  return [0, 1, 2].reduce((n, a) => n * computeSteps(Math.max(dims[a], patch[a]), patch[a], stepFraction).length, 1);
}

/** Segmenta um volume normalizado (z, y, x). Devolve as etiquetas (argmax) com as mesmas dimensões. */
export async function slidingWindow(img: Float32Array, dims: Dims3, o: SlidingOptions): Promise<Uint8Array> {
  const [pz, py, px] = o.patch;
  // dimensões com enchimento até ao tamanho do patch (centrado, como no nnU-Net)
  const D: Dims3 = [Math.max(dims[0], pz), Math.max(dims[1], py), Math.max(dims[2], px)];
  const off: Dims3 = [Math.floor((D[0] - dims[0]) / 2), Math.floor((D[1] - dims[1]) / 2), Math.floor((D[2] - dims[2]) / 2)];
  const pad = o.padValue ?? 0;
  const at = (z: number, y: number, x: number) => {
    const zz = z - off[0], yy = y - off[1], xx = x - off[2];
    if (zz < 0 || yy < 0 || xx < 0 || zz >= dims[0] || yy >= dims[1] || xx >= dims[2]) return pad;
    return img[xx + dims[2] * (yy + dims[1] * zz)];
  };
  const sz = computeSteps(D[0], pz, o.stepFraction);
  const sy = computeSteps(D[1], py, o.stepFraction);
  const sx = computeSteps(D[2], px, o.stepFraction);
  const total = sz.length * sy.length * sx.length;
  const gauss = gaussianImportance(o.patch);
  const C = o.numClasses;
  const plane = D[1] * D[2];
  const out = new Uint8Array(dims[0] * dims[1] * dims[2]);

  // acumulador por fatia: planos [slab0, slab0 + pz)
  let slab0 = sz[0];
  let acc = new Float32Array(C * pz * plane);
  const patchBuf = new Float32Array(pz * py * px);
  let done = 0;

  const finalize = (zFrom: number, zTo: number) => {
    for (let z = zFrom; z < zTo; z++) {
      const zz = z - off[0];
      if (zz < 0 || zz >= dims[0]) continue;
      const lz = z - slab0;
      for (let y = 0; y < D[1]; y++) {
        const yy = y - off[1];
        if (yy < 0 || yy >= dims[1]) continue;
        for (let x = 0; x < D[2]; x++) {
          const xx = x - off[2];
          if (xx < 0 || xx >= dims[2]) continue;
          const base = lz * plane + y * D[2] + x;
          let best = 0, bv = -Infinity;
          for (let c = 0; c < C; c++) {
            const v = acc[c * pz * plane + base];
            if (v > bv) {
              bv = v;
              best = c;
            }
          }
          out[xx + dims[2] * (yy + dims[1] * zz)] = best;
        }
      }
    }
  };

  for (let iz = 0; iz < sz.length; iz++) {
    const z0 = sz[iz];
    // desloca a fatia: os planos anteriores a z0 já não recebem contribuições
    if (z0 > slab0) {
      finalize(slab0, z0);
      const shift = z0 - slab0;
      const nacc = new Float32Array(C * pz * plane);
      for (let c = 0; c < C; c++)
        nacc.set(acc.subarray(c * pz * plane + shift * plane, (c + 1) * pz * plane), c * pz * plane);
      acc = nacc;
      slab0 = z0;
    }
    for (const y0 of sy)
      for (const x0 of sx) {
        if (o.shouldStop?.()) throw new Error('Segmentação cancelada.');
        let q = 0;
        for (let z = 0; z < pz; z++)
          for (let y = 0; y < py; y++)
            for (let x = 0; x < px; x++) patchBuf[q++] = at(z0 + z, y0 + y, x0 + x);
        const logits = await o.predict(patchBuf);
        const n = pz * py * px;
        q = 0;
        for (let z = 0; z < pz; z++) {
          const lz = z0 + z - slab0;
          for (let y = 0; y < py; y++)
            for (let x = 0; x < px; x++, q++) {
              const g = gauss[q];
              const base = lz * plane + (y0 + y) * D[2] + (x0 + x);
              for (let c = 0; c < C; c++) acc[c * pz * plane + base] += logits[c * n + q] * g;
            }
        }
        done++;
        o.onProgress?.(done, total);
      }
  }
  finalize(slab0, slab0 + pz);
  return out;
}

/** Normalização de intensidades segundo o manifesto. */
export function normalize(data: Float32Array, n: { type: 'ct'; clip: [number, number]; mean: number; std: number } | { type: 'zscore' }): void {
  if (n.type === 'ct') {
    const [lo, hi] = n.clip;
    for (let i = 0; i < data.length; i++) {
      const v = data[i] < lo ? lo : data[i] > hi ? hi : data[i];
      data[i] = (v - n.mean) / n.std;
    }
  } else {
    let s = 0, s2 = 0;
    for (const v of data) {
      s += v;
      s2 += v * v;
    }
    const m = s / data.length, sd = Math.sqrt(Math.max(1e-8, s2 / data.length - m * m));
    for (let i = 0; i < data.length; i++) data[i] = (data[i] - m) / sd;
  }
}
