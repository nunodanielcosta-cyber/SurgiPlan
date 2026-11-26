import { LABEL_BONE, LABEL_NONE, LABEL_RECON } from './labels';
import type { Dims, Vec3 } from './volume';

export interface EditContext {
  labels: Uint8Array;
  /** Profundidade desde a pele original (décimas de mm). */
  depth: Uint16Array;
  dims: Dims;
  spacing: Vec3;
  origin: Vec3;
}

export interface SurfacePoint {
  p: Vec3;
  n: Vec3; // normal exterior (unitária)
}

/** Alteração reversível do volume de labels. */
export interface Diff {
  indices: Int32Array;
  before: Uint8Array;
  after: Uint8Array;
}

class DiffBuilder {
  private idx: number[] = [];
  private bef: number[] = [];
  private aft: number[] = [];
  constructor(private labels: Uint8Array) {}
  set(i: number, v: number) {
    const old = this.labels[i];
    if (old === v) return;
    this.idx.push(i);
    this.bef.push(old);
    this.aft.push(v);
    this.labels[i] = v;
  }
  build(): Diff {
    return { indices: Int32Array.from(this.idx), before: Uint8Array.from(this.bef), after: Uint8Array.from(this.aft) };
  }
}

export function undoDiff(labels: Uint8Array, d: Diff) {
  for (let i = 0; i < d.indices.length; i++) labels[d.indices[i]] = d.before[i];
}
export function redoDiff(labels: Uint8Array, d: Diff) {
  for (let i = 0; i < d.indices.length; i++) labels[d.indices[i]] = d.after[i];
}

/** Labels afetadas por um diff (para remalhar só o necessário). */
export function diffLabels(d: Diff): Set<number> {
  const s = new Set<number>();
  for (let i = 0; i < d.before.length; i++) {
    s.add(d.before[i]);
    s.add(d.after[i]);
  }
  s.delete(LABEL_NONE);
  return s;
}

// ---------- vetores ----------
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a: Vec3): Vec3 => {
  const l = length(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function voxelIndex(ctx: EditContext, p: Vec3): number {
  const i = Math.round((p[0] - ctx.origin[0]) / ctx.spacing[0]);
  const j = Math.round((p[1] - ctx.origin[1]) / ctx.spacing[1]);
  const k = Math.round((p[2] - ctx.origin[2]) / ctx.spacing[2]);
  const [nx, ny, nz] = ctx.dims;
  if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return -1;
  return i + nx * (j + ny * k);
}

export function labelAt(ctx: EditContext, p: Vec3): number {
  const id = voxelIndex(ctx, p);
  return id < 0 ? LABEL_NONE : ctx.labels[id];
}

// ---------- seleção por raio (ray marching no volume) ----------

export interface PickOptions {
  /** Labels que contam como "sólidas" para o raio. */
  pickable: Set<number>;
  /** Devolve false se o ponto estiver cortado por um plano de corte. */
  clipTest?: (p: Vec3) => boolean;
}

/** Interseção de um raio com o volume de labels. dir deve ser unitário. */
export function raymarch(ctx: EditContext, from: Vec3, dir: Vec3, opts: PickOptions): SurfacePoint | null {
  const [nx, ny, nz] = ctx.dims;
  const lo = ctx.origin;
  const hi: Vec3 = [lo[0] + (nx - 1) * ctx.spacing[0], lo[1] + (ny - 1) * ctx.spacing[1], lo[2] + (nz - 1) * ctx.spacing[2]];
  // interseção com a caixa (slab)
  let t0 = 0, t1 = Infinity;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(dir[a]) < 1e-12) {
      if (from[a] < lo[a] || from[a] > hi[a]) return null;
      continue;
    }
    let ta = (lo[a] - from[a]) / dir[a];
    let tb = (hi[a] - from[a]) / dir[a];
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
  }
  if (t0 > t1) return null;
  const step = Math.min(ctx.spacing[0], ctx.spacing[1], ctx.spacing[2]) * 0.4;
  for (let t = t0; t <= t1; t += step) {
    const p: Vec3 = [from[0] + dir[0] * t, from[1] + dir[1] * t, from[2] + dir[2] * t];
    const l = labelAt(ctx, p);
    if (l !== LABEL_NONE && opts.pickable.has(l) && (!opts.clipTest || opts.clipTest(p))) {
      // refina para trás
      let a = t - step, b = t;
      for (let it = 0; it < 6; it++) {
        const m = (a + b) / 2;
        const pm: Vec3 = [from[0] + dir[0] * m, from[1] + dir[1] * m, from[2] + dir[2] * m];
        const lm = labelAt(ctx, pm);
        if (lm !== LABEL_NONE && opts.pickable.has(lm)) b = m;
        else a = m;
      }
      const ph: Vec3 = [from[0] + dir[0] * b, from[1] + dir[1] * b, from[2] + dir[2] * b];
      let n = surfaceNormal(ctx, ph, opts.pickable);
      if (dot(n, dir) > 0) n = scale(n, -1);
      return { p: ph, n };
    }
  }
  return null;
}

/** Normal exterior estimada pela ocupação da vizinhança (raio 2 voxels). */
export function surfaceNormal(ctx: EditContext, p: Vec3, solid: Set<number>): Vec3 {
  const [nx, ny, nz] = ctx.dims;
  const ci = Math.round((p[0] - ctx.origin[0]) / ctx.spacing[0]);
  const cj = Math.round((p[1] - ctx.origin[1]) / ctx.spacing[1]);
  const ck = Math.round((p[2] - ctx.origin[2]) / ctx.spacing[2]);
  let gx = 0, gy = 0, gz = 0;
  const R = 2;
  for (let dk = -R; dk <= R; dk++)
    for (let dj = -R; dj <= R; dj++)
      for (let di = -R; di <= R; di++) {
        const i = ci + di, j = cj + dj, k = ck + dk;
        if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
        if (!solid.has(ctx.labels[i + nx * (j + ny * k)])) continue;
        gx -= di;
        gy -= dj;
        gz -= dk;
      }
  return normalize([gx * ctx.spacing[0], gy * ctx.spacing[1], gz * ctx.spacing[2]]);
}

/**
 * Densifica uma polilinha sobre a superfície: interpola entre pontos e reprojeta
 * cada amostra na superfície ao longo da normal.
 */
export function densifyOnSurface(ctx: EditContext, pts: SurfacePoint[], stepMm: number, opts: PickOptions): SurfacePoint[] {
  if (pts.length < 2) return pts.slice();
  const out: SurfacePoint[] = [pts[0]];
  for (let s = 0; s < pts.length - 1; s++) {
    const a = pts[s], b = pts[s + 1];
    const L = length(sub(b.p, a.p));
    const n = Math.max(1, Math.ceil(L / stepMm));
    for (let q = 1; q <= n; q++) {
      const t = q / n;
      const p = lerp(a.p, b.p, t);
      const nn = normalize(lerp(a.n, b.n, t));
      const from = add(p, scale(nn, 15));
      const hit = q === n ? null : raymarch(ctx, from, scale(nn, -1), opts);
      if (hit && length(sub(hit.p, p)) < 15) out.push(hit);
      else out.push(q === n ? b : { p, n: nn });
    }
  }
  return out;
}

export function polylineLength(pts: SurfacePoint[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += length(sub(pts[i].p, pts[i - 1].p));
  return L;
}

export interface IncisionOptions {
  /** Abertura da ferida à superfície (mm) – simula afastamento dos bordos. */
  widthTop: number;
  /** Largura no fundo da incisão (mm). */
  widthBottom: number;
  /** Profundidade (mm). */
  depth: number;
  /** Não cortar osso (bisturi não corta osso). */
  stopAtBone: boolean;
  /** Voxels a preservar (estruturas críticas dissecadas e mantidas). */
  protect?: Uint8Array;
}

/** Incisão: varre uma cunha ao longo do trajeto, para dentro ao longo da normal. */
export function carveIncision(ctx: EditContext, path: SurfacePoint[], o: IncisionOptions): Diff {
  const db = new DiffBuilder(ctx.labels);
  const [nx, ny, nz] = ctx.dims;
  const sp = ctx.spacing;
  const step = Math.min(sp[0], sp[1], sp[2]) * 0.5;
  for (const sPt of path) {
    for (let t = -1; t <= o.depth; t += step) {
      const f = Math.max(0, t) / o.depth;
      const r = Math.max(0.5 * Math.min(...sp), (o.widthTop / 2) * (1 - f) + (o.widthBottom / 2) * f);
      const c = sub(sPt.p, scale(sPt.n, t));
      const i0 = Math.floor((c[0] - r - ctx.origin[0]) / sp[0]), i1 = Math.ceil((c[0] + r - ctx.origin[0]) / sp[0]);
      const j0 = Math.floor((c[1] - r - ctx.origin[1]) / sp[1]), j1 = Math.ceil((c[1] + r - ctx.origin[1]) / sp[1]);
      const k0 = Math.floor((c[2] - r - ctx.origin[2]) / sp[2]), k1 = Math.ceil((c[2] + r - ctx.origin[2]) / sp[2]);
      for (let k = Math.max(0, k0); k <= Math.min(nz - 1, k1); k++)
        for (let j = Math.max(0, j0); j <= Math.min(ny - 1, j1); j++)
          for (let i = Math.max(0, i0); i <= Math.min(nx - 1, i1); i++) {
            const x = ctx.origin[0] + i * sp[0] - c[0];
            const y = ctx.origin[1] + j * sp[1] - c[1];
            const z = ctx.origin[2] + k * sp[2] - c[2];
            if (x * x + y * y + z * z > r * r) continue;
            const id = i + nx * (j + ny * k);
            const l = ctx.labels[id];
            if (l === LABEL_NONE) continue;
            if (o.stopAtBone && l === LABEL_BONE) continue;
            if (o.protect && o.protect[id]) continue;
            if (ctx.depth[id] > (o.depth + 0.5) * 10) continue;
            db.set(id, LABEL_NONE);
          }
    }
  }
  return db.build();
}

export interface RegionOptions {
  /** Profundidade máxima a partir da pele original (mm). */
  depth: number;
  /** Tecidos afetados. */
  tissues: Set<number>;
  mode: 'remove' | 'mirror';
  /** Plano médio-sagital (x, mm) para o espelho. */
  midX?: number;
  /** Voxels a preservar (estruturas críticas). */
  protect?: Uint8Array;
}

function pointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Região delimitada por um contorno desenhado na pele e extrudida para dentro.
 *  - remove: dissecção / ressecção dos tecidos escolhidos até à profundidade indicada
 *  - mirror: reconstrução do defeito por espelho do lado contralateral
 */
export function regionEdit(ctx: EditContext, contour: SurfacePoint[], o: RegionOptions): Diff {
  const db = new DiffBuilder(ctx.labels);
  if (contour.length < 3) return db.build();
  const [nx, ny, nz] = ctx.dims;
  const sp = ctx.spacing;
  // plano médio do contorno
  let c: Vec3 = [0, 0, 0];
  let n: Vec3 = [0, 0, 0];
  for (const q of contour) {
    c = add(c, q.p);
    n = add(n, q.n);
  }
  c = scale(c, 1 / contour.length);
  n = normalize(n);
  const helper: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize(cross(n, helper));
  const v = cross(n, u);
  const poly = contour.map((q) => {
    const d = sub(q.p, c);
    return [dot(d, u), dot(d, v)] as [number, number];
  });
  let dev = 0;
  for (const q of contour) dev = Math.max(dev, Math.abs(dot(sub(q.p, c), n)));

  // Caixa envolvente: contorno ± (profundidade + margem)
  const margin = o.depth + 6;
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const q of contour)
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], q.p[a] - margin);
      hi[a] = Math.max(hi[a], q.p[a] + margin);
    }
  const i0 = Math.max(0, Math.floor((lo[0] - ctx.origin[0]) / sp[0])), i1 = Math.min(nx - 1, Math.ceil((hi[0] - ctx.origin[0]) / sp[0]));
  const j0 = Math.max(0, Math.floor((lo[1] - ctx.origin[1]) / sp[1])), j1 = Math.min(ny - 1, Math.ceil((hi[1] - ctx.origin[1]) / sp[1]));
  const k0 = Math.max(0, Math.floor((lo[2] - ctx.origin[2]) / sp[2])), k1 = Math.min(nz - 1, Math.ceil((hi[2] - ctx.origin[2]) / sp[2]));
  const bx = i1 - i0 + 1, by = j1 - j0 + 1, bz = k1 - k0 + 1;
  if (bx <= 0 || by <= 0 || bz <= 0) return db.build();
  const maxDepth = o.depth * 10;
  const midX = o.midX ?? 0;

  // 1) Voxels da superfície cutânea (pele original) e se estão dentro do contorno desenhado
  const surfT = 1.6 * Math.max(sp[0], sp[1], sp[2]) * 10;
  const bn = bx * by * bz;
  const dist = new Float32Array(bn).fill(1e9);
  const inside = new Uint8Array(bn);
  const g = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  let q = 0;
  for (let k = k0; k <= k1; k++)
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++, q++) {
        const dep = ctx.depth[g(i, j, k)];
        if (dep === 0 || dep > surfT) continue;
        dist[q] = 0;
        const d = sub([ctx.origin[0] + i * sp[0], ctx.origin[1] + j * sp[1], ctx.origin[2] + k * sp[2]], c);
        if (Math.abs(dot(d, n)) <= dev + 8 && pointInPolygon(dot(d, u), dot(d, v), poly)) inside[q] = 1;
      }

  // 2) Cada voxel herda a pertença do ponto de pele mais próximo (chanfro local com propagação)
  const offs: { dx: number; dy: number; dz: number; w: number; o: number }[] = [];
  for (let dz = -1; dz <= 0; dz++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (dz === 0 && (dy > 0 || (dy === 0 && dx >= 0))) continue;
        offs.push({ dx, dy, dz, w: Math.hypot(dx * sp[0], dy * sp[1], dz * sp[2]), o: dx + bx * (dy + by * dz) });
      }
  const pass = (forward: boolean) => {
    const sgn = forward ? 1 : -1;
    for (let kk = 0; kk < bz; kk++) {
      const k = forward ? kk : bz - 1 - kk;
      for (let jj = 0; jj < by; jj++) {
        const j = forward ? jj : by - 1 - jj;
        for (let ii = 0; ii < bx; ii++) {
          const i = forward ? ii : bx - 1 - ii;
          const p = i + bx * (j + by * k);
          let best = dist[p];
          if (best === 0) continue;
          let fl = inside[p];
          for (const f of offs) {
            const a = i + sgn * f.dx, b = j + sgn * f.dy, cc = k + sgn * f.dz;
            if (a < 0 || a >= bx || b < 0 || b >= by || cc < 0 || cc >= bz) continue;
            const nb = p + sgn * f.o;
            const cand = dist[nb] + f.w;
            if (cand < best) {
              best = cand;
              fl = inside[nb];
            }
          }
          dist[p] = best;
          inside[p] = fl;
        }
      }
    }
  };
  pass(true);
  pass(false);

  // 3) Aplica a operação aos voxels "por baixo" da região, até à profundidade pedida
  q = 0;
  for (let k = k0; k <= k1; k++)
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++, q++) {
        if (!inside[q]) continue;
        const id = g(i, j, k);
        if (ctx.depth[id] > maxDepth || ctx.depth[id] === 0) continue;
        const l = ctx.labels[id];
        if (o.mode === 'remove') {
          if (l !== LABEL_NONE && o.tissues.has(l) && !(o.protect && o.protect[id])) db.set(id, LABEL_NONE);
        } else {
          if (l !== LABEL_NONE) continue;
          const mx = 2 * midX - (ctx.origin[0] + i * sp[0]);
          const mi = Math.round((mx - ctx.origin[0]) / sp[0]);
          if (mi < 0 || mi >= nx) continue;
          const ml = ctx.labels[mi + nx * (j + ny * k)];
          if (ml !== LABEL_NONE && ml !== LABEL_RECON && o.tissues.has(ml)) db.set(id, LABEL_RECON);
        }
      }
  return db.build();
}

/** Plano médio-sagital estimado pelo centro de massa do corpo em x. */
export function estimateMidX(ctx: EditContext): number {
  const [nx, ny, nz] = ctx.dims;
  let sx = 0, n = 0, id = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, id++)
        if (ctx.labels[id] !== LABEL_NONE) {
          sx += i;
          n++;
        }
  return ctx.origin[0] + (n ? sx / n : nx / 2) * ctx.spacing[0];
}

export function diffVolumeMm3(ctx: EditContext, d: Diff): number {
  return d.indices.length * ctx.spacing[0] * ctx.spacing[1] * ctx.spacing[2];
}

/** Área (mm²) do contorno projetado no seu plano médio. */
export function contourArea(contour: SurfacePoint[]): number {
  if (contour.length < 3) return 0;
  let c: Vec3 = [0, 0, 0];
  let n: Vec3 = [0, 0, 0];
  for (const q of contour) {
    c = add(c, q.p);
    n = add(n, q.n);
  }
  c = scale(c, 1 / contour.length);
  n = normalize(n);
  const u = normalize(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const v = cross(n, u);
  let a = 0;
  for (let i = 0; i < contour.length; i++) {
    const p = sub(contour[i].p, c), q = sub(contour[(i + 1) % contour.length].p, c);
    a += dot(p, u) * dot(q, v) - dot(q, u) * dot(p, v);
  }
  return Math.abs(a) / 2;
}
