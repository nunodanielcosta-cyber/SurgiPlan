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
  const fg = (x: number, y: number, z: number) => {
    const v = trilinear(g, x, y, z);
    return hi ? v - iso : iso - v;
  };
  // procura o cruzamento dentro(+) → fora(−) mais perto de s = 0 em [a, b]
  const search = (fn: typeof f, px: number, py: number, pz: number, nx: number, ny: number, nz: number, a: number, b: number, st: number) => {
    let best = NaN;
    let prevS = a, prev = fn(px + a * nx, py + a * ny, pz + a * nz);
    for (let s = a + st; s <= b + 1e-9; s += st) {
      const cur = fn(px + s * nx, py + s * ny, pz + s * nz);
      if (prev > 0 && cur <= 0) {
        const t = prevS + (st * prev) / (prev - cur);
        if (!(Math.abs(t) >= Math.abs(best))) best = t;
      }
      prev = cur;
      prevS = s;
    }
    return best;
  };
  for (let v = 0; v < nv; v++) {
    const px = P[3 * v], py = P[3 * v + 1], pz = P[3 * v + 2];
    const nx = N[3 * v], ny = N[3 * v + 1], nz = N[3 * v + 2];
    if (!(nx * nx + ny * ny + nz * nz > 0.5)) continue;
    let best: number;
    if (opt.sample) {
      // grosso → fino: primeiro na grelha (barata), depois na amostragem fina só à volta (±½ voxel)
      const c = search(fg, px, py, pz, nx, ny, nz, -R, R, h / 4);
      best = Number.isFinite(c) ? search(f, px, py, pz, nx, ny, nz, Math.max(-R, c - h / 2), Math.min(R, c + h / 2), step) : NaN;
      if (!Number.isFinite(best)) best = search(f, px, py, pz, nx, ny, nz, -R, R, step);
    } else best = search(f, px, py, pz, nx, ny, nz, -R, R, step);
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

/**
 * Subdivisão adaptativa: divide ao meio as arestas onde a superfície curva (ângulo entre as normais dos extremos
 * ≥ `minAngleDeg`) e que são mais compridas do que `minEdgeMm`, triangulando cada face com 1, 2 ou 3 arestas
 * divididas (a malha continua fechada e sem fendas, porque a divisão é por aresta, partilhada pelas duas faces).
 * Os vértices novos ficam no ponto médio, com a normal média; depois da projeção (refineToIso) passam a seguir a
 * superfície real — mais vértices só onde a curvatura o pede (dentes, órbita, apófises), não na malha toda.
 */
export function subdivideCurved(m: MeshData, opt: { minAngleDeg?: number; minEdgeMm: number; maxNewFrac?: number }): { mesh: MeshData; added: number } {
  const P = m.positions, N = m.normals, I = m.indices, nv = P.length / 3;
  const cosT = Math.cos(((opt.minAngleDeg ?? 25) * Math.PI) / 180), minE2 = opt.minEdgeMm * opt.minEdgeMm;
  const maxNew = Math.floor(nv * (opt.maxNewFrac ?? 0.6));
  const mid = new Map<number, number>();
  const key = (a: number, b: number) => (a < b ? a * nv + b : b * nv + a);
  const newP: number[] = [], newN: number[] = [];
  const want = (a: number, b: number) => {
    const d = N[3 * a] * N[3 * b] + N[3 * a + 1] * N[3 * b + 1] + N[3 * a + 2] * N[3 * b + 2];
    if (d > cosT) return false;
    const dx = P[3 * a] - P[3 * b], dy = P[3 * a + 1] - P[3 * b + 1], dz = P[3 * a + 2] - P[3 * b + 2];
    return dx * dx + dy * dy + dz * dz >= minE2;
  };
  // 1) arestas a dividir (por ordem de ângulo, até ao limite de vértices novos)
  const cand: { k: number; a: number; b: number; d: number }[] = [];
  for (let t = 0; t < I.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const a = I[t + e], b = I[t + ((e + 1) % 3)];
      if (a < b && want(a, b)) cand.push({ k: key(a, b), a, b, d: N[3 * a] * N[3 * b] + N[3 * a + 1] * N[3 * b + 1] + N[3 * a + 2] * N[3 * b + 2] });
    }
  // arestas interiores aparecem nas duas faces com a < b numa delas: garantir unicidade
  cand.sort((x, y) => x.d - y.d);
  for (const c of cand) {
    if (mid.has(c.k)) continue;
    if (mid.size >= maxNew) break;
    const id = nv + newP.length / 3;
    mid.set(c.k, id);
    newP.push((P[3 * c.a] + P[3 * c.b]) / 2, (P[3 * c.a + 1] + P[3 * c.b + 1]) / 2, (P[3 * c.a + 2] + P[3 * c.b + 2]) / 2);
    let nx = N[3 * c.a] + N[3 * c.b], ny = N[3 * c.a + 1] + N[3 * c.b + 1], nz = N[3 * c.a + 2] + N[3 * c.b + 2];
    const l = Math.hypot(nx, ny, nz) || 1;
    newN.push(nx / l, ny / l, nz / l);
  }
  if (!mid.size) return { mesh: m, added: 0 };
  // 2) triangular cada face conforme as arestas divididas (mantendo a orientação a→b→c)
  const out: number[] = [];
  for (let t = 0; t < I.length; t += 3) {
    const v = [I[t], I[t + 1], I[t + 2]];
    const mm = [0, 1, 2].map((e) => mid.get(key(v[e], v[(e + 1) % 3])) ?? -1); // mm[e] = meio da aresta v[e]→v[e+1]
    const n = mm.filter((x) => x >= 0).length;
    if (n === 0) out.push(v[0], v[1], v[2]);
    else if (n === 3) out.push(v[0], mm[0], mm[2], mm[0], v[1], mm[1], mm[2], mm[1], v[2], mm[0], mm[1], mm[2]);
    else if (n === 1) {
      const e = mm.findIndex((x) => x >= 0), a = v[e], b = v[(e + 1) % 3], c = v[(e + 2) % 3], x = mm[e];
      out.push(a, x, c, x, b, c);
    } else {
      // duas arestas: e1 = a sem divisão; a = v[(e1+2)%3]... rodar para que a aresta não dividida seja c→a
      const e0 = mm.findIndex((x) => x < 0); // aresta v[e0]→v[e0+1] não dividida
      const a = v[(e0 + 1) % 3], b = v[(e0 + 2) % 3], c = v[e0];
      const mab = mm[(e0 + 1) % 3], mbc = mm[(e0 + 2) % 3]; // a→b e b→c divididas; c→a não
      out.push(mab, b, mbc, a, mab, mbc, a, mbc, c);
    }
  }
  const pos = new Float32Array(P.length + newP.length);
  pos.set(P);
  pos.set(newP, P.length);
  const nor = new Float32Array(N.length + newN.length);
  nor.set(N);
  nor.set(newN, N.length);
  return { mesh: { positions: pos, normals: nor, indices: Uint32Array.from(out) }, added: mid.size };
}
