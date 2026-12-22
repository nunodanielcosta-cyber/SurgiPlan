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
   * só suaviza os deslocamentos que discordam da média dos vizinhos por mais do que esta fração do voxel
   * (cruzamentos espúrios); os outros ficam exatamente no cruzamento. Por omissão ½ voxel; Infinity = nunca
   * suaviza, 0 = suaviza todos.
   */
  outlierVox?: number;
  /**
   * amostrador das intensidades (LPS, mm) em vez da grelha de trabalho: p. ex. os cortes DICOM originais, com
   * resolução nativa quando o volume de trabalho foi reduzido
   */
  sample?: (x: number, y: number, z: number) => number;
  /** passo da procura ao longo da normal (mm); por omissão ¼ do voxel da grelha */
  stepMm?: number;
  /**
   * memória da procura anterior: vértices com exatamente a mesma posição e normal (zonas que uma edição não tocou)
   * reaproveitam o cruzamento encontrado da última vez, sem voltar a amostrar a imagem
   */
  cache?: RefineCache;
}

/** Memória de cruzamentos por vértice (posição + normal exatas → deslocamento), para refazer só o que mudou. */
export class RefineCache {
  private table = new Int32Array(0); // endereçamento aberto: índice do vértice + 1 (0 = vazio)
  private key = new Float32Array(0);
  private val = new Float32Array(0);
  hits = 0;
  /** hash de 32 bits das 6 coordenadas (bits exatos), mistura do murmur3 */
  static hash(p: Float32Array, n: Float32Array, v: number): number {
    const u = new Uint32Array(p.buffer, p.byteOffset + 12 * v, 3), w = new Uint32Array(n.buffer, n.byteOffset + 12 * v, 3);
    let h = 0x9747b28c;
    for (let i = 0; i < 6; i++) {
      let k = i < 3 ? u[i] : w[i - 3];
      k = Math.imul(k, 0xcc9e2d51);
      k = (k << 15) | (k >>> 17);
      k = Math.imul(k, 0x1b873593);
      h ^= k;
      h = (h << 13) | (h >>> 19);
      h = (Math.imul(h, 5) + 0xe6546b64) | 0;
    }
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  }
  private same(i: number, p: Float32Array, n: Float32Array, v: number) {
    for (let c = 0; c < 3; c++) if (this.key[6 * i + c] !== p[3 * v + c] || this.key[6 * i + 3 + c] !== n[3 * v + c]) return false;
    return true;
  }
  /** deslocamento guardado (NaN = sem cruzamento), ou undefined se o vértice não estava na malha anterior */
  get(p: Float32Array, n: Float32Array, v: number, h: number): number | undefined {
    const T = this.table, mask = T.length - 1;
    if (!T.length) return undefined;
    for (let s = h & mask; ; s = (s + 1) & mask) {
      const e = T[s];
      if (!e) return undefined;
      if (this.same(e - 1, p, n, v)) {
        this.hits++;
        return this.val[e - 1];
      }
    }
  }
  /** substitui o conteúdo pelos vértices desta malha */
  store(p: Float32Array, n: Float32Array, hashes: Uint32Array, shift: Float32Array, ok: Uint8Array) {
    const nv = shift.length;
    let size = 1;
    while (size < 2 * nv) size <<= 1;
    const T = (this.table = new Int32Array(size)), mask = size - 1;
    this.key = new Float32Array(6 * nv);
    this.val = new Float32Array(nv);
    for (let v = 0; v < nv; v++) {
      for (let c = 0; c < 3; c++) (this.key[6 * v + c] = p[3 * v + c]), (this.key[6 * v + 3 + c] = n[3 * v + c]);
      this.val[v] = ok[v] ? shift[v] : NaN;
      let s = hashes[v] & mask;
      while (T[s]) s = (s + 1) & mask;
      T[s] = v + 1;
    }
  }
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
  /** vértices reaproveitados da procura anterior (memória) */
  reused?: number;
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
  const C = opt.cache, hashes = C ? new Uint32Array(nv) : null;
  if (C) C.hits = 0;
  for (let v = 0; v < nv; v++) {
    const px = P[3 * v], py = P[3 * v + 1], pz = P[3 * v + 2];
    const nx = N[3 * v], ny = N[3 * v + 1], nz = N[3 * v + 2];
    if (!(nx * nx + ny * ny + nz * nz > 0.5)) continue;
    let best: number;
    if (C) {
      const hv = (hashes![v] = RefineCache.hash(P, N, v));
      const c = C.get(P, N, v, hv);
      if (c !== undefined) {
        if (Number.isFinite(c)) (shift[v] = c), (ok[v] = 1);
        continue;
      }
    }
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
  if (C) C.store(P, N, hashes!, shift, ok);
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
  const outTol = (opt.outlierVox ?? 0.5) * h;
  let cur = shift;
  for (let it = 0; it < (opt.smoothIter ?? 1); it++) {
    const nxt = new Float32Array(nv);
    for (let v = 0; v < nv; v++) {
      if (!ok[v]) continue;
      let s = cur[v] * 2, w = 2, sn = 0, wn = 0;
      for (let q = adjStart[v]; q < adjStart[v + 1]; q++) {
        const u = adj[q];
        if (ok[u]) {
          s += cur[u];
          w++;
          sn += cur[u];
          wn++;
        }
      }
      nxt[v] = !wn || Math.abs(cur[v] - sn / wn) <= outTol ? cur[v] : s / w;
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
  return { mesh: { positions: out, normals: computeNormals(out, I), indices: I }, stats: { reused: C?.hits ?? 0, moved, total: nv, meanShiftMm: moved ? sum / moved : 0 } };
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
export function subdivideCurved(m: MeshData, opt: { minAngleDeg?: number; minEdgeMm: number; maxNewFrac?: number; vertexLabels?: Uint8Array }): { mesh: MeshData; added: number; vertexLabels?: Uint8Array } {
  const P = m.positions, N = m.normals, I = m.indices, nv = P.length / 3, nt = I.length / 3;
  const cosT = Math.cos(((opt.minAngleDeg ?? 25) * Math.PI) / 180), minE2 = opt.minEdgeMm * opt.minEdgeMm;
  const maxNew = Math.floor(nv * (opt.maxNewFrac ?? 0.6));
  // tabela de arestas (CSR pelo menor índice; cada aresta uma só vez): eStart[a]..eStart[a+1] → (b, meio)
  const eStart = new Int32Array(nv + 1);
  for (let t = 0; t < I.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const a = I[t + e], b = I[t + ((e + 1) % 3)];
      eStart[(a < b ? a : b) + 1]++;
    }
  for (let v = 0; v < nv; v++) eStart[v + 1] += eStart[v];
  const eB = new Int32Array(eStart[nv]).fill(-1), fill = eStart.slice(0, nv);
  for (let t = 0; t < I.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const a0 = I[t + e], b0 = I[t + ((e + 1) % 3)], a = a0 < b0 ? a0 : b0, b = a0 < b0 ? b0 : a0;
      let dup = false;
      for (let q = eStart[a]; q < fill[a]; q++) if (eB[q] === b) { dup = true; break; }
      if (!dup) eB[fill[a]++] = b;
    }
  const find = (a0: number, b0: number) => {
    const a = a0 < b0 ? a0 : b0, b = a0 < b0 ? b0 : a0;
    for (let q = eStart[a]; q < fill[a]; q++) if (eB[q] === b) return q;
    return -1;
  };
  // 1) arestas candidatas (ângulo entre normais e comprimento), por ordem de ângulo até ao limite
  const ne = eB.length, eDot = new Float32Array(ne).fill(2), eA = new Int32Array(ne);
  let nc = 0;
  for (let a = 0; a < nv; a++)
    for (let q = eStart[a]; q < fill[a]; q++) {
      const b = eB[q];
      eA[q] = a;
      const d = N[3 * a] * N[3 * b] + N[3 * a + 1] * N[3 * b + 1] + N[3 * a + 2] * N[3 * b + 2];
      if (d > cosT) continue;
      const dx = P[3 * a] - P[3 * b], dy = P[3 * a + 1] - P[3 * b + 1], dz = P[3 * a + 2] - P[3 * b + 2];
      if (dx * dx + dy * dy + dz * dz < minE2) continue;
      eDot[q] = d;
      nc++;
    }
  if (!nc || !maxNew) return { mesh: m, added: 0, vertexLabels: opt.vertexLabels };
  let cand = new Int32Array(nc);
  for (let q = 0, k = 0; q < ne; q++) if (eDot[q] < 2) cand[k++] = q;
  if (nc > maxNew) cand = Int32Array.from(cand).sort((x, y) => eDot[x] - eDot[y]).subarray(0, maxNew);
  const added = cand.length;
  const eMid = new Int32Array(ne).fill(-1);
  const pos = new Float32Array(P.length + 3 * added), nor = new Float32Array(N.length + 3 * added);
  pos.set(P);
  nor.set(N);
  // etiquetas por vértice (cores do corpo): o vértice novo herda a do extremo com menor índice
  const VL = opt.vertexLabels, outL = VL ? new Uint8Array(nv + added) : undefined;
  if (VL) outL!.set(VL);
  for (let k = 0; k < added; k++) {
    const q = cand[k], a = eA[q], b = eB[q], id = nv + k;
    eMid[q] = id;
    if (outL) outL[id] = VL![a];
    for (let c = 0; c < 3; c++) pos[3 * id + c] = (P[3 * a + c] + P[3 * b + c]) / 2;
    const nx = N[3 * a] + N[3 * b], ny = N[3 * a + 1] + N[3 * b + 1], nz = N[3 * a + 2] + N[3 * b + 2];
    const l = Math.hypot(nx, ny, nz) || 1;
    nor[3 * id] = nx / l;
    nor[3 * id + 1] = ny / l;
    nor[3 * id + 2] = nz / l;
  }
  // 2) triangular cada face conforme as arestas divididas (mantendo a orientação a→b→c)
  const out = new Uint32Array(I.length + 9 * nt); // limite: cada face → até 4
  let o = 0;
  const mm = [0, 0, 0], v = [0, 0, 0];
  for (let t = 0; t < I.length; t += 3) {
    v[0] = I[t]; v[1] = I[t + 1]; v[2] = I[t + 2];
    let n = 0;
    for (let e = 0; e < 3; e++) {
      const q = find(v[e], v[(e + 1) % 3]);
      mm[e] = q >= 0 ? eMid[q] : -1; // meio da aresta v[e]→v[e+1]
      if (mm[e] >= 0) n++;
    }
    if (n === 0) {
      out[o++] = v[0]; out[o++] = v[1]; out[o++] = v[2];
    } else if (n === 3) {
      out.set([v[0], mm[0], mm[2], mm[0], v[1], mm[1], mm[2], mm[1], v[2], mm[0], mm[1], mm[2]], o);
      o += 12;
    } else if (n === 1) {
      const e = mm[0] >= 0 ? 0 : mm[1] >= 0 ? 1 : 2, a = v[e], b = v[(e + 1) % 3], c = v[(e + 2) % 3], x = mm[e];
      out.set([a, x, c, x, b, c], o);
      o += 6;
    } else {
      const e0 = mm[0] < 0 ? 0 : mm[1] < 0 ? 1 : 2; // aresta v[e0]→v[e0+1] não dividida
      const a = v[(e0 + 1) % 3], b = v[(e0 + 2) % 3], c = v[e0];
      const mab = mm[(e0 + 1) % 3], mbc = mm[(e0 + 2) % 3];
      out.set([mab, b, mbc, a, mab, mbc, a, mbc, c], o);
      o += 9;
    }
  }
  return { mesh: { positions: pos, normals: nor, indices: out.slice(0, o) }, added, vertexLabels: outL };
}
