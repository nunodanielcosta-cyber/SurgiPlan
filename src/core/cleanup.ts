/**
 * Limpeza de segmentações automáticas: remove ilhas pequenas (componentes 6-conexos abaixo de um volume
 * mínimo ou de uma fração do maior) e preenche buracos fechados (só voxels sem estrutura).
 */
import type { Dims, Vec3 } from './volume';

export interface BBox {
  i0: number;
  i1: number;
  j0: number;
  j1: number;
  k0: number;
  k1: number;
}

/** Caixa envolvente de cada estrutura, numa só passagem. */
export function structureBoxes(structs: Uint8Array, dims: Dims): Map<number, BBox> {
  const [nx, ny, nz] = dims;
  const m = new Map<number, BBox>();
  let q = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, q++) {
        const s = structs[q];
        if (!s) continue;
        const b = m.get(s);
        if (!b) m.set(s, { i0: i, i1: i, j0: j, j1: j, k0: k, k1: k });
        else {
          if (i < b.i0) b.i0 = i;
          if (i > b.i1) b.i1 = i;
          if (j < b.j0) b.j0 = j;
          if (j > b.j1) b.j1 = j;
          if (k < b.k0) b.k0 = k;
          if (k > b.k1) b.k1 = k;
        }
      }
  return m;
}

export interface CleanResult {
  removedVoxels: number;
  removedIslands: number;
  filledVoxels: number;
  keptComponents: number;
}

export function cleanStructure(structs: Uint8Array, dims: Dims, spacing: Vec3, id: number, box: BBox, o: { minMm3?: number; relMin?: number; fillHoles?: boolean } = {}): CleanResult {
  const [nx, ny] = dims;
  const vox = spacing[0] * spacing[1] * spacing[2];
  const minVox = Math.max(1, Math.round((o.minMm3 ?? 30) / vox));
  // grelha local com 1 voxel de margem
  const i0 = Math.max(0, box.i0 - 1), j0 = Math.max(0, box.j0 - 1), k0 = Math.max(0, box.k0 - 1);
  const i1 = Math.min(dims[0] - 1, box.i1 + 1), j1 = Math.min(dims[1] - 1, box.j1 + 1), k1 = Math.min(dims[2] - 1, box.k1 + 1);
  const w = i1 - i0 + 1, h = j1 - j0 + 1, d = k1 - k0 + 1;
  const g = (i: number, j: number, k: number) => i0 + i + nx * (j0 + j + ny * (k0 + k));
  const lab = new Int32Array(w * h * d);
  const sizes: number[] = [0];
  const stack: number[] = [];
  const nbr = (l: number, cb: (m: number) => void) => {
    const i = l % w, j = Math.floor(l / w) % h, k = Math.floor(l / (w * h));
    if (i > 0) cb(l - 1);
    if (i < w - 1) cb(l + 1);
    if (j > 0) cb(l - w);
    if (j < h - 1) cb(l + w);
    if (k > 0) cb(l - w * h);
    if (k < d - 1) cb(l + w * h);
  };
  const isId = (l: number) => {
    const i = l % w, j = Math.floor(l / w) % h, k = Math.floor(l / (w * h));
    return structs[g(i, j, k)] === id;
  };
  for (let l = 0; l < lab.length; l++) {
    if (lab[l] || !isId(l)) continue;
    const c = sizes.length;
    sizes.push(0);
    lab[l] = c;
    stack.push(l);
    while (stack.length) {
      const a = stack.pop()!;
      sizes[c]++;
      nbr(a, (b) => {
        if (!lab[b] && isId(b)) {
          lab[b] = c;
          stack.push(b);
        }
      });
    }
  }
  const largest = Math.max(0, ...sizes);
  const thr = Math.max(minVox, Math.round((o.relMin ?? 0.05) * largest));
  let removedVoxels = 0, removedIslands = 0, keptComponents = 0;
  const drop = new Uint8Array(sizes.length);
  for (let c = 1; c < sizes.length; c++) {
    if (sizes[c] < thr) {
      drop[c] = 1;
      removedIslands++;
      removedVoxels += sizes[c];
    } else keptComponents++;
  }
  for (let l = 0; l < lab.length; l++)
    if (lab[l] && drop[lab[l]]) {
      const i = l % w, j = Math.floor(l / w) % h, k = Math.floor(l / (w * h));
      structs[g(i, j, k)] = 0;
      lab[l] = 0;
    }
  // buracos: fundo (não-id) que não toca o bordo da caixa
  let filledVoxels = 0;
  if (o.fillHoles !== false) {
    const out = new Uint8Array(lab.length);
    for (let l = 0; l < lab.length; l++) {
      const i = l % w, j = Math.floor(l / w) % h, k = Math.floor(l / (w * h));
      const border = i === 0 || j === 0 || k === 0 || i === w - 1 || j === h - 1 || k === d - 1;
      if (!border || lab[l] || out[l]) continue;
      out[l] = 1;
      stack.push(l);
      while (stack.length) {
        const a = stack.pop()!;
        nbr(a, (b) => {
          if (!out[b] && !lab[b]) {
            out[b] = 1;
            stack.push(b);
          }
        });
      }
    }
    for (let l = 0; l < lab.length; l++) {
      if (lab[l] || out[l]) continue;
      const i = l % w, j = Math.floor(l / w) % h, k = Math.floor(l / (w * h));
      const q = g(i, j, k);
      if (structs[q] === 0) {
        structs[q] = id;
        filledVoxels++;
      }
    }
  }
  return { removedVoxels, removedIslands, filledVoxels, keptComponents };
}
