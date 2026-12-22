/**
 * Detalhe sub-voxel das malhas: a malha sai da máscara de etiquetas desfocada (degraus de voxel, e o desfoque
 * encolhe as estruturas finas). Aqui cada vértice é deslocado ao longo da sua normal até ao ponto onde a
 * intensidade da TAC (interpolação trilinear) cruza o limiar do tecido, usando o efeito de volume parcial
 * para recuperar a posição real da fronteira abaixo do tamanho do voxel.
 *
 * Proteções: só procura até `maxShiftVox` voxels; só aceita um cruzamento dentro→fora (alto→baixo para
 * `insideHigh`); vértices sem cruzamento (p. ex. paredes de ressecções simuladas, onde a TAC continua com
 * tecido) ficam onde estavam; o deslocamento é suavizado no anel de vizinhos (sem ruído vértice a vértice).
 */
import { computeNormals, type MeshData } from './surfaceNets';
import type { Dims, Vec3 } from './volume';

export interface RefineGrid {
  data: ArrayLike<number>;
  dims: Dims;
  spacing: Vec3;
  origin: Vec3;
}

export interface RefineOptions {
  iso: number;
  /** dentro = intensidade acima do limiar (osso, corpo vs ar) */
  insideHigh?: boolean;
  /** deslocamento máximo, em voxels (por omissão 1,5) */
  maxShiftVox?: number;
  /** iterações de suavização do campo de deslocamentos (por omissão 1) */
  smoothIter?: number;
  /**
   * amostrador das intensidades (LPS, mm) em vez da grelha de trabalho: p. ex. os cortes DICOM originais, com
   * resolução nativa quando o volume de trabalho foi reduzido
   */
  sample?: (x: number, y: number, z: number) => number;
  /** passo da procura ao longo da normal (mm); por omissão ¼ do voxel da grelha */
  stepMm?: number;
}

export function trilinear(g: RefineGrid, x: number, y: number, z: number): number {
  const [nx, ny, nz] = g.dims;
  const fx = (x - g.origin[0]) / g.spacing[0], fy = (y - g.origin[1]) / g.spacing[1], fz = (z - g.origin[2]) / g.spacing[2];
  const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
  if (i < 0 || j < 0 || k < 0 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return NaN;
  const tx = fx - i, ty = fy - j, tz = fz - k, d = g.data, sxy = nx * ny;
  const b = i + nx * j + sxy * k;
  const c00 = d[b] * (1 - tx) + d[b + 1] * tx;
  const c10 = d[b + nx] * (1 - tx) + d[b + nx + 1] * tx;
  const c01 = d[b + sxy] * (1 - tx) + d[b + sxy + 1] * tx;
  const c11 = d[b + sxy + nx] * (1 - tx) + d[b + sxy + nx + 1] * tx;
  return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
}

export interface RefineStats {
  moved: number;
  total: number;
  meanShiftMm: number;
}

/** Devolve uma nova malha (mesma topologia) com os vértices na fronteira de intensidade. */
export function refineToIso(m: MeshData, g: RefineGrid, opt: RefineOptions): { mesh: MeshData; stats: RefineStats } {
  const P = m.positions, N = m.normals, nv = P.length / 3;
  const iso = opt.iso, hi = opt.insideHigh !== false;
  const h = Math.min(g.spacing[0], g.spacing[1], g.spacing[2]);
  const R = (opt.maxShiftVox ?? 1.5) * h, step = opt.stepMm ?? h / 4;
  const smp = opt.sample ?? ((x: number, y: number, z: number) => trilinear(g, x, y, z));
  const shift = new Float32Array(nv), ok = new Uint8Array(nv);
  // valor "dentro" positivo
  const f = (x: number, y: number, z: number) => {
    const v = smp(x, y, z);
    return hi ? v - iso : iso - v;
  };
  for (let v = 0; v < nv; v++) {
    const px = P[3 * v], py = P[3 * v + 1], pz = P[3 * v + 2];
    const nx = N[3 * v], ny = N[3 * v + 1], nz = N[3 * v + 2];
    if (!(nx * nx + ny * ny + nz * nz > 0.5)) continue;
    // procura o cruzamento dentro(+) → fora(−) mais perto de s = 0, nos dois sentidos
    let best = NaN;
    let prevS = -R, prev = f(px - R * nx, py - R * ny, pz - R * nz);
    for (let s = -R + step; s <= R + 1e-9; s += step) {
      const cur = f(px + s * nx, py + s * ny, pz + s * nz);
      if (prev > 0 && cur <= 0) {
        const t = prevS + (step * prev) / (prev - cur);
        if (!(Math.abs(t) >= Math.abs(best))) best = t;
      }
      prev = cur;
      prevS = s;
    }
    if (Number.isFinite(best)) {
      shift[v] = best;
      ok[v] = 1;
    }
  }
  // vizinhança (anel 1) para suavizar o campo de deslocamentos
  const I = m.indices, adjStart = new Int32Array(nv + 1);
  for (let t = 0; t < I.length; t++) adjStart[I[t] + 1] += 2;
  for (let v = 0; v < nv; v++) adjStart[v + 1] += adjStart[v];
  const adj = new Int32Array(adjStart[nv]), fill = adjStart.slice(0, nv);
  for (let t = 0; t < I.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const a = I[t + e], b = I[t + ((e + 1) % 3)];
      adj[fill[a]++] = b;
      adj[fill[b]++] = a;
    }
  let cur = shift;
  for (let it = 0; it < (opt.smoothIter ?? 1); it++) {
    const nxt = new Float32Array(nv);
    for (let v = 0; v < nv; v++) {
      if (!ok[v]) continue;
      let s = cur[v] * 2, w = 2;
      for (let q = adjStart[v]; q < adjStart[v + 1]; q++) {
        const u = adj[q];
        if (ok[u]) {
          s += cur[u];
          w++;
        }
      }
      nxt[v] = s / w;
    }
    cur = nxt;
  }
  const out = new Float32Array(P.length);
  let moved = 0, sum = 0;
  for (let v = 0; v < nv; v++) {
    const s = ok[v] ? cur[v] : 0;
    out[3 * v] = P[3 * v] + s * N[3 * v];
    out[3 * v + 1] = P[3 * v + 1] + s * N[3 * v + 1];
    out[3 * v + 2] = P[3 * v + 2] + s * N[3 * v + 2];
    if (ok[v]) {
      moved++;
      sum += Math.abs(s);
    }
  }
  return { mesh: { positions: out, normals: computeNormals(out, I), indices: I }, stats: { moved, total: nv, meanShiftMm: moved ? sum / moved : 0 } };
}

/**
 * Limiar próprio de uma estrutura com contraste (vasos): média da intensidade dentro da estrutura (sem a orla de
 * 1 voxel) e numa casca de 1–2 voxels à volta; o limiar é o ponto médio. null se o contraste for < 100 HU
 * (sem contraste, a fronteira da segmentação é a melhor estimativa).
 */
export function contrastIso(data: ArrayLike<number>, labels: Uint8Array, dims: Dims, id: number): number | null {
  const [nx, ny, nz] = dims, sxy = nx * ny;
  let i0 = nx, i1 = -1, j0 = ny, j1 = -1, k0 = nz, k1 = -1;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0, b = nx * (j + ny * k); i < nx; i++)
        if (labels[b + i] === id) {
          if (i < i0) i0 = i;
          if (i > i1) i1 = i;
          if (j < j0) j0 = j;
          if (j > j1) j1 = j;
          if (k < k0) k0 = k;
          if (k > k1) k1 = k;
        }
  if (i1 < 0) return null;
  let sIn = 0, nIn = 0, sOut = 0, nOut = 0;
  const N6 = [1, -1, nx, -nx, sxy, -sxy];
  for (let k = Math.max(1, k0 - 2); k <= Math.min(nz - 2, k1 + 2); k++)
    for (let j = Math.max(1, j0 - 2); j <= Math.min(ny - 2, j1 + 2); j++)
      for (let i = Math.max(1, i0 - 2); i <= Math.min(nx - 2, i1 + 2); i++) {
        const q = i + nx * j + sxy * k;
        const inside = labels[q] === id;
        let nearIn = 0;
        for (const d of N6) if (labels[q + d] === id) nearIn++;
        if (inside && nearIn === 6) {
          sIn += data[q];
          nIn++;
        } else if (!inside) {
          // casca: a 1–2 voxels da estrutura
          let near = nearIn > 0;
          if (!near) for (const d of N6) if (labels[q + 2 * d] === id) near = true;
          if (near) {
            sOut += data[q];
            nOut++;
          }
        }
      }
  if (nIn < 10 || nOut < 10) return null;
  const a = sIn / nIn, b = sOut / nOut;
  return Math.abs(a - b) >= 100 ? (a + b) / 2 : null;
}
