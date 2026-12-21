/**
 * Utilitários partilhados pelos módulos regionais (tiroide, parótida, orofaringe, seios perinasais,
 * leito operatório e validação): recolha de voxels por nome, distâncias entre conjuntos de pontos,
 * lúmen aéreo por corte e máscaras simples.
 */
import { LABEL_AIR } from './labels';
import type { Vec3, Volume } from './volume';

export type Names = Map<number, string>;
export type Grid = Pick<Volume, 'dims' | 'spacing' | 'origin'>;

export interface RegionInput {
  vol: Volume;
  labels: Uint8Array;
  structs: Uint8Array | null;
  names: Names;
  midX: number;
}

export const idsMatching = (names: Names, re: RegExp, not?: RegExp) =>
  new Set([...names].filter(([, n]) => re.test(n) && !(not && not.test(n))).map(([id]) => id));

export function posOf(g: Grid, id: number): Vec3 {
  const [nx, ny] = g.dims;
  const i = id % nx, j = Math.floor(id / nx) % ny, k = Math.floor(id / (nx * ny));
  return [g.origin[0] + i * g.spacing[0], g.origin[1] + j * g.spacing[1], g.origin[2] + k * g.spacing[2]];
}

export function indexOf(g: Grid, p: Vec3): number {
  const [nx, ny, nz] = g.dims;
  const i = Math.round((p[0] - g.origin[0]) / g.spacing[0]), j = Math.round((p[1] - g.origin[1]) / g.spacing[1]), k = Math.round((p[2] - g.origin[2]) / g.spacing[2]);
  if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return -1;
  return i + nx * (j + ny * k);
}

/** Índices dos voxels de um conjunto de estruturas. */
export function voxelsOf(structs: Uint8Array | null, ids: Set<number>): number[] {
  const out: number[] = [];
  if (!structs || !ids.size) return out;
  for (let i = 0; i < structs.length; i++) if (ids.has(structs[i])) out.push(i);
  return out;
}

export const centroid = (pts: Vec3[]): Vec3 => {
  const c: Vec3 = [0, 0, 0];
  for (const p of pts) {
    c[0] += p[0];
    c[1] += p[1];
    c[2] += p[2];
  }
  const n = Math.max(1, pts.length);
  return [c[0] / n, c[1] / n, c[2] / n];
};

export const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Voxels de fronteira de uma lista de voxels (pelo menos um vizinho-6 fora). */
export function boundary(g: Grid, vox: number[]): number[] {
  const set = new Set(vox);
  const [nx, ny] = g.dims, sl = nx * ny;
  return vox.filter((i) => !set.has(i + 1) || !set.has(i - 1) || !set.has(i + nx) || !set.has(i - nx) || !set.has(i + sl) || !set.has(i - sl));
}

/**
 * Índice espacial (grelha de células) para distâncias mínimas rápidas entre nuvens de pontos.
 */
export class PointIndex {
  private cells = new Map<string, Vec3[]>();
  constructor(pts: Vec3[], private cell = 6) {
    for (const p of pts) {
      const k = this.key(p);
      let a = this.cells.get(k);
      if (!a) this.cells.set(k, (a = []));
      a.push(p);
    }
  }
  get size() {
    return this.cells.size;
  }
  private key(p: Vec3) {
    return `${Math.floor(p[0] / this.cell)},${Math.floor(p[1] / this.cell)},${Math.floor(p[2] / this.cell)}`;
  }
  /** ponto mais próximo até maxMm (null se nenhum) */
  nearest(p: Vec3, maxMm = 60): { d: number; q: Vec3 } | null {
    if (!this.cells.size) return null;
    const ci = Math.floor(p[0] / this.cell), cj = Math.floor(p[1] / this.cell), ck = Math.floor(p[2] / this.cell);
    let best = null as { d: number; q: Vec3 } | null;
    const R = Math.ceil(maxMm / this.cell);
    for (let r = 0; r <= R; r++) {
      // anel r (cubo oco)
      for (let a = -r; a <= r; a++)
        for (let b = -r; b <= r; b++)
          for (let c = -r; c <= r; c++) {
            if (Math.max(Math.abs(a), Math.abs(b), Math.abs(c)) !== r) continue;
            const arr = this.cells.get(`${ci + a},${cj + b},${ck + c}`);
            if (!arr) continue;
            for (const q of arr) {
              const d = dist(p, q);
              if (!best || d < best.d) best = { d, q };
            }
          }
      const b = best as { d: number; q: Vec3 } | null;
      if (b && b.d <= r * this.cell) break;
    }
    const b = best as { d: number; q: Vec3 } | null;
    return b && b.d <= maxMm ? b : null;
  }
}

/** Distância mínima entre dois conjuntos de pontos (e os pontos mais próximos). */
export function minDistance(a: Vec3[], b: Vec3[], maxMm = 80): { d: number; pa: Vec3; pb: Vec3 } | null {
  if (!a.length || !b.length) return null;
  const [small, big, swap] = a.length <= b.length ? [a, b, false] : [b, a, true];
  const idx = new PointIndex(big, 6);
  let best: { d: number; pa: Vec3; pb: Vec3 } | null = null;
  for (const p of small) {
    const n = idx.nearest(p, best ? Math.min(best.d, maxMm) : maxMm);
    if (n && (!best || n.d < best.d)) best = swap ? { d: n.d, pa: n.q, pb: p } : { d: n.d, pa: p, pb: n.q };
  }
  return best;
}

/** Amostra uma polilinha em pontos a cada stepMm. */
export function samplePolyline(pts: Vec3[], stepMm = 1): Vec3[] {
  const out: Vec3[] = [];
  for (let s = 0; s + 1 < pts.length; s++) {
    const a = pts[s], b = pts[s + 1];
    const n = Math.max(1, Math.ceil(dist(a, b) / stepMm));
    for (let q = 0; q < n; q++) {
      const t = q / n;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  if (pts.length) out.push(pts[pts.length - 1]);
  return out;
}

/** Esfera (centro, raio) em índices de voxels. */
export function sphereVoxels(g: Grid, c: Vec3, r: number): number[] {
  const out: number[] = [];
  const [nx, ny, nz] = g.dims, sp = g.spacing, o = g.origin;
  const i0 = Math.max(0, Math.floor((c[0] - r - o[0]) / sp[0])), i1 = Math.min(nx - 1, Math.ceil((c[0] + r - o[0]) / sp[0]));
  const j0 = Math.max(0, Math.floor((c[1] - r - o[1]) / sp[1])), j1 = Math.min(ny - 1, Math.ceil((c[1] + r - o[1]) / sp[1]));
  const k0 = Math.max(0, Math.floor((c[2] - r - o[2]) / sp[2])), k1 = Math.min(nz - 1, Math.ceil((c[2] + r - o[2]) / sp[2]));
  for (let k = k0; k <= k1; k++)
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const x = o[0] + i * sp[0], y = o[1] + j * sp[1], z = o[2] + k * sp[2];
        if ((x - c[0]) ** 2 + (y - c[1]) ** 2 + (z - c[2]) ** 2 <= r * r) out.push(i + nx * (j + ny * k));
      }
  return out;
}

/** Componente 2D de ar (4-conexa) num corte k a partir de um píxel semente; limita a maxPx. */
export function airComponent2D(g: Grid, labels: Uint8Array, k: number, seedI: number, seedJ: number, maxPx = 20000): number[] {
  const [nx, ny] = g.dims, sl = nx * ny;
  const start = seedI + nx * seedJ;
  if (labels[k * sl + start] !== LABEL_AIR) return [];
  const seen = new Set<number>([start]);
  const q = [start];
  while (q.length && seen.size < maxPx) {
    const p = q.pop()!;
    const i = p % nx, j = (p - i) / nx;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ii = i + di, jj = j + dj;
      if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
      const pp = ii + nx * jj;
      if (seen.has(pp) || labels[k * sl + pp] !== LABEL_AIR) continue;
      seen.add(pp);
      q.push(pp);
    }
  }
  return [...seen];
}

/** Lúmen aéreo num corte: o componente de ar mais próximo de (x, y) dentro de raio rMm. */
export interface Lumen2D {
  z: number;
  k: number;
  cx: number;
  cy: number;
  areaMm2: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export function lumenNear(g: Grid, labels: Uint8Array, k: number, x: number, y: number, rMm: number, maxAreaMm2 = 1500): Lumen2D | null {
  const [nx, ny] = g.dims, sp = g.spacing, o = g.origin, sl = nx * ny;
  const ci = Math.round((x - o[0]) / sp[0]), cj = Math.round((y - o[1]) / sp[1]);
  const R = Math.ceil(rMm / sp[0]);
  let best: number[] | null = null, bestD = Infinity;
  const tried = new Set<number>();
  for (let dj = -R; dj <= R; dj++)
    for (let di = -R; di <= R; di++) {
      const i = ci + di, j = cj + dj;
      if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
      const p = i + nx * j;
      if (labels[k * sl + p] !== LABEL_AIR || tried.has(p)) continue;
      const d = Math.hypot(di * sp[0], dj * sp[1]);
      if (d > rMm) continue;
      const comp = airComponent2D(g, labels, k, i, j, Math.ceil(maxAreaMm2 / (sp[0] * sp[1])) + 1);
      for (const c of comp) tried.add(c);
      if (comp.length * sp[0] * sp[1] > maxAreaMm2) continue; // ar exterior/cavidade grande
      if (d < bestD) {
        bestD = d;
        best = comp;
      }
    }
  if (!best || best.length < 3) return null;
  let sx = 0, sy = 0, xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  for (const p of best) {
    const xx = o[0] + (p % nx) * sp[0], yy = o[1] + Math.floor(p / nx) * sp[1];
    sx += xx;
    sy += yy;
    xMin = Math.min(xMin, xx);
    xMax = Math.max(xMax, xx);
    yMin = Math.min(yMin, yy);
    yMax = Math.max(yMax, yy);
  }
  return { z: o[2] + k * sp[2], k, cx: sx / best.length, cy: sy / best.length, areaMm2: best.length * sp[0] * sp[1], xMin, xMax, yMin, yMax };
}

/**
 * Traqueia corte a corte, do corte mais baixo para cima até zTop: semente = maior componente de ar
 * perto da linha média no corte inferior, depois segue o centroide.
 */
export function trackTrachea(inp: Pick<RegionInput, 'vol' | 'labels' | 'midX'>, zTop: number): Lumen2D[] {
  const { vol, labels, midX } = inp;
  const [nx, ny, nz] = vol.dims, sp = vol.spacing, o = vol.origin, sl = nx * ny;
  // semente: corte inferior com ar perto da linha média (procura até 20 mm acima do fundo); sem ele, procura até
  // 60 mm e ±15 mm da linha média (pescoço rodado/fletido, linha média estimada desviada)
  let prev: Lumen2D | null = null;
  const seedAt = (k: number, halfMm: number) => {
    let best: Lumen2D | null = null;
    const r = Math.round(halfMm / sp[0]), ic = Math.round((midX - o[0]) / sp[0]);
    for (let di = -r; di <= r; di += Math.max(1, Math.round(3 / sp[0])))
      for (let j = 0; j < ny; j += 2) {
        const i = ic + di;
        if (i < 0 || i >= nx || labels[k * sl + i + nx * j] !== LABEL_AIR) continue;
        const l = lumenNear(vol, labels, k, o[0] + i * sp[0], o[1] + j * sp[1], 3, 900);
        if (l && l.areaMm2 >= 40 && Math.abs(l.cx - midX) <= Math.max(3, halfMm) + 5 && (!best || l.areaMm2 > best.areaMm2)) best = l;
      }
    return best;
  };
  const track = (seed: Lumen2D): Lumen2D[] => {
    const out: Lumen2D[] = [seed];
    let prev = seed;
    for (let k = seed.k + 1; k < nz; k++) {
      const z = o[2] + k * sp[2];
      if (z > zTop) break;
      const l = lumenNear(vol, labels, k, prev.cx, prev.cy, 8, 900);
      if (!l || l.areaMm2 < 0.25 * prev.areaMm2 || Math.hypot(l.cx - prev.cx, l.cy - prev.cy) > 8) {
        // falha de um corte: tenta o seguinte antes de desistir
        const l2 = k + 1 < nz ? lumenNear(vol, labels, k + 1, prev.cx, prev.cy, 8, 900) : null;
        if (!l2) break;
        continue;
      }
      out.push(l);
      prev = l;
    }
    return out;
  };
  for (let k = 0; k < Math.min(nz, Math.ceil(20 / sp[2])) && !prev; k++) prev = seedAt(k, 0);
  let best: Lumen2D[] = prev ? track(prev) : [];
  // trajeto curto (carina, brônquio, pulmão): tenta sementes mais acima e fica com o que sobe mais
  if (best.length * sp[2] < 40)
    for (let k = 0; k < Math.min(nz, Math.ceil(100 / sp[2])); k += Math.max(1, Math.round(5 / sp[2]))) {
      const sd = seedAt(k, 15);
      if (!sd) continue;
      const t = track(sd);
      if (t[t.length - 1].z > (best.at(-1)?.z ?? -Infinity)) best = t;
    }
  return best;
}

/** Mediana. */
export function median(a: number[]): number {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

export interface TumorGroup {
  id: number;
  name: string;
  vox: number[];
  c: Vec3;
}

/** Estruturas «tumor» (cada uma com os seus voxels e centroide), para escolher a da região certa. */
export function tumorGroups(g: Grid, structs: Uint8Array | null, names: Names, re = /tumor|neoplasia|lesão/i): TumorGroup[] {
  const ids = idsMatching(names, re);
  if (!structs || !ids.size) return [];
  const by = new Map<number, number[]>();
  for (let i = 0; i < structs.length; i++) {
    const s = structs[i];
    if (!ids.has(s)) continue;
    let a = by.get(s);
    if (!a) by.set(s, (a = []));
    a.push(i);
  }
  return [...by].map(([id, vox]) => ({ id, name: names.get(id) ?? '', vox, c: centroid(vox.map((i) => posOf(g, i))) }));
}
