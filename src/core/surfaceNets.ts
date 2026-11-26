import type { Dims, Vec3 } from './volume';

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

class F32 {
  a: Float32Array;
  n = 0;
  constructor(cap: number) {
    this.a = new Float32Array(Math.max(16, cap));
  }
  push3(x: number, y: number, z: number) {
    if (this.n + 3 > this.a.length) {
      const b = new Float32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = x;
    this.a[this.n++] = y;
    this.a[this.n++] = z;
  }
  done() {
    return this.a.slice(0, this.n);
  }
}
class U32 {
  a: Uint32Array;
  n = 0;
  constructor(cap: number) {
    this.a = new Uint32Array(Math.max(16, cap));
  }
  push3(x: number, y: number, z: number) {
    if (this.n + 3 > this.a.length) {
      const b = new Uint32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = x;
    this.a[this.n++] = y;
    this.a[this.n++] = z;
  }
  done() {
    return this.a.slice(0, this.n);
  }
}

// cantos do cubo: bit0 = x, bit1 = y, bit2 = z
const EDGES: [number, number][] = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

/**
 * Extração de isosuperfície por "Surface Nets" (dual). O campo é considerado
 * "dentro" quando > iso. O campo deve ter margem de zeros para a malha fechar.
 * As posições são devolvidas em mm: origin + índice * spacing.
 */
export function surfaceNets(field: Float32Array, dims: Dims, iso: number, origin: Vec3, spacing: Vec3): MeshData {
  const [nx, ny, nz] = dims;
  const cx = nx - 1, cy = ny - 1, cz = nz - 1;
  if (cx < 1 || cy < 1 || cz < 1) {
    return { positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0) };
  }
  const cellVert = new Int32Array(cx * cy * cz).fill(-1);
  const pos = new F32(65536);
  const idx = new U32(131072);
  const cornerOff = [0, 1, nx, nx + 1, nx * ny, nx * ny + 1, nx * ny + nx, nx * ny + nx + 1];
  const v = new Float64Array(8);
  let vcount = 0;

  for (let k = 0; k < cz; k++) {
    for (let j = 0; j < cy; j++) {
      for (let i = 0; i < cx; i++) {
        const g = i + nx * (j + ny * k);
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const val = field[g + cornerOff[c]];
          v[c] = val;
          if (val > iso) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;

        let sx = 0, sy = 0, sz = 0, cnt = 0;
        for (let e = 0; e < 12; e++) {
          const a = EDGES[e][0], b = EDGES[e][1];
          const ia = (mask >> a) & 1, ib = (mask >> b) & 1;
          if (ia === ib) continue;
          const d = v[b] - v[a];
          const t = d === 0 ? 0.5 : (iso - v[a]) / d;
          sx += (a & 1) + t * ((b & 1) - (a & 1));
          sy += ((a >> 1) & 1) + t * (((b >> 1) & 1) - ((a >> 1) & 1));
          sz += ((a >> 2) & 1) + t * (((b >> 2) & 1) - ((a >> 2) & 1));
          cnt++;
        }
        const cell = i + cx * (j + cy * k);
        cellVert[cell] = vcount++;
        pos.push3(
          origin[0] + (i + sx / cnt) * spacing[0],
          origin[1] + (j + sy / cnt) * spacing[1],
          origin[2] + (k + sz / cnt) * spacing[2],
        );

        const in0 = mask & 1;
        // Aresta em x (cantos 0-1): células vizinhas em y e z
        if (j > 0 && k > 0 && in0 !== ((mask >> 1) & 1)) {
          const c0 = cellVert[cell];
          const c1 = cellVert[cell - cx];
          const c2 = cellVert[cell - cx - cx * cy];
          const c3 = cellVert[cell - cx * cy];
          quad(idx, in0 === 1, c0, c1, c2, c3);
        }
        // Aresta em y (cantos 0-2): vizinhas em z e x
        if (k > 0 && i > 0 && in0 !== ((mask >> 2) & 1)) {
          const c0 = cellVert[cell];
          const c1 = cellVert[cell - cx * cy];
          const c2 = cellVert[cell - cx * cy - 1];
          const c3 = cellVert[cell - 1];
          quad(idx, in0 === 1, c0, c1, c2, c3);
        }
        // Aresta em z (cantos 0-4): vizinhas em x e y
        if (i > 0 && j > 0 && in0 !== ((mask >> 4) & 1)) {
          const c0 = cellVert[cell];
          const c1 = cellVert[cell - 1];
          const c2 = cellVert[cell - 1 - cx];
          const c3 = cellVert[cell - cx];
          quad(idx, in0 === 1, c0, c1, c2, c3);
        }
      }
    }
  }

  const positions = pos.done();
  const indices = idx.done();
  const normals = computeNormals(positions, indices);
  return { positions, normals, indices };
}

function quad(out: U32, forward: boolean, a: number, b: number, c: number, d: number) {
  if (forward) {
    out.push3(a, b, c);
    out.push3(a, c, d);
  } else {
    out.push3(a, c, b);
    out.push3(a, d, c);
  }
}

export function computeNormals(p: Float32Array, idx: Uint32Array): Float32Array {
  const n = new Float32Array(p.length);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const o of [a, b, c]) {
      n[o] += nx;
      n[o + 1] += ny;
      n[o + 2] += nz;
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    n[i] /= l;
    n[i + 1] /= l;
    n[i + 2] /= l;
  }
  return n;
}

/** Volume fechado (mm³) e área (mm²) de uma malha triangular. */
export function meshStats(m: MeshData): { volume: number; area: number } {
  const p = m.positions, idx = m.indices;
  let vol = 0, area = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const bx = p[b], by = p[b + 1], bz = p[b + 2];
    const cxp = p[c], cyp = p[c + 1], czp = p[c + 2];
    vol += (ax * (by * czp - bz * cyp) - ay * (bx * czp - bz * cxp) + az * (bx * cyp - by * cxp)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cxp - ax, vy = cyp - ay, vz = czp - az;
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return { volume: vol, area };
}

/**
 * Suavização de Taubin (λ/μ): remove o "efeito degrau" dos voxels sem encolher a malha.
 * Altera as posições in-place e recalcula as normais.
 */
export function taubinSmooth(m: MeshData, iterations = 8, lambda = 0.5, mu = -0.53): MeshData {
  const nv = m.positions.length / 3;
  if (!nv || iterations <= 0) return m;
  const idx = m.indices;
  // adjacência CSR
  const deg = new Uint32Array(nv + 1);
  for (let t = 0; t < idx.length; t += 3) {
    deg[idx[t]] += 2;
    deg[idx[t + 1]] += 2;
    deg[idx[t + 2]] += 2;
  }
  const start = new Uint32Array(nv + 1);
  for (let i = 0; i < nv; i++) start[i + 1] = start[i] + deg[i];
  const fill = start.slice(0, nv);
  const adj = new Uint32Array(start[nv]);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    adj[fill[a]++] = b; adj[fill[a]++] = c;
    adj[fill[b]++] = a; adj[fill[b]++] = c;
    adj[fill[c]++] = a; adj[fill[c]++] = b;
  }
  const p = m.positions;
  const tmp = new Float32Array(p.length);
  const step = (f: number) => {
    for (let i = 0; i < nv; i++) {
      const s = start[i], e = start[i + 1];
      if (e === s) {
        tmp[i * 3] = p[i * 3]; tmp[i * 3 + 1] = p[i * 3 + 1]; tmp[i * 3 + 2] = p[i * 3 + 2];
        continue;
      }
      let x = 0, y = 0, z = 0;
      for (let q = s; q < e; q++) {
        const j = adj[q] * 3;
        x += p[j]; y += p[j + 1]; z += p[j + 2];
      }
      const inv = 1 / (e - s);
      tmp[i * 3] = p[i * 3] + f * (x * inv - p[i * 3]);
      tmp[i * 3 + 1] = p[i * 3 + 1] + f * (y * inv - p[i * 3 + 1]);
      tmp[i * 3 + 2] = p[i * 3 + 2] + f * (z * inv - p[i * 3 + 2]);
    }
    p.set(tmp);
  };
  for (let it = 0; it < iterations; it++) {
    step(lambda);
    step(mu);
  }
  m.normals = computeNormals(p, idx);
  return m;
}
