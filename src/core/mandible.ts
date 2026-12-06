/**
 * Mandibulectomia segmentar por osteotomias, guias de corte específicos do doente e placa de
 * reconstrução pré-moldada.
 */
import { strokeDistance, textStrokes } from './engrave';
import { LABEL_BONE, LABEL_NONE, LABEL_RECON } from './labels';
import { catmullRom } from './fibula';
import { raymarch, surfaceNormal, type Diff, type EditContext, type SurfacePoint } from './edits';
import { surfaceNets, taubinSmooth, type MeshData } from './surfaceNets';
import { gaussianBlur3D, type Vec3 } from './volume';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => scale(a, 1 / (len(a) || 1));

export interface OsteotomyPlane {
  /** ponto na superfície vestibular onde foi marcada a osteotomia */
  p: Vec3;
  /** normal do plano, a apontar para o segmento ressecado */
  n: Vec3;
  /** direção vestibular (exterior) no local */
  out: Vec3;
}

/** Eixo principal do osso à volta de p (PCA dos voxels ósseos num raio). */
export function localBoneAxis(ctx: EditContext, p: Vec3, radius: number, labels: Set<number> = new Set([LABEL_BONE])): Vec3 {
  const [nx, ny, nz] = ctx.dims, sp = ctx.spacing, o = ctx.origin;
  const pts: Vec3[] = [];
  const i0 = Math.max(0, Math.floor((p[0] - radius - o[0]) / sp[0])), i1 = Math.min(nx - 1, Math.ceil((p[0] + radius - o[0]) / sp[0]));
  const j0 = Math.max(0, Math.floor((p[1] - radius - o[1]) / sp[1])), j1 = Math.min(ny - 1, Math.ceil((p[1] + radius - o[1]) / sp[1]));
  const k0 = Math.max(0, Math.floor((p[2] - radius - o[2]) / sp[2])), k1 = Math.min(nz - 1, Math.ceil((p[2] + radius - o[2]) / sp[2]));
  for (let k = k0; k <= k1; k++)
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        if (!labels.has(ctx.labels[i + nx * (j + ny * k)])) continue;
        const q: Vec3 = [o[0] + i * sp[0], o[1] + j * sp[1], o[2] + k * sp[2]];
        if (len(sub(q, p)) <= radius) pts.push(q);
      }
  if (pts.length < 10) return [1, 0, 0];
  const m: Vec3 = scale(pts.reduce((a, q) => add(a, q), [0, 0, 0] as Vec3), 1 / pts.length);
  const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const q of pts) {
    const d = sub(q, m);
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[3 * a + b] += d[a] * d[b];
  }
  // iteração de potência → vetor próprio principal
  let v: Vec3 = [1, 0.3, 0.1];
  for (let it = 0; it < 60; it++) v = norm([C[0] * v[0] + C[1] * v[1] + C[2] * v[2], C[3] * v[0] + C[4] * v[1] + C[5] * v[2], C[6] * v[0] + C[7] * v[1] + C[8] * v[2]]);
  return v;
}

/** Planos de osteotomia a partir do contorno marcado (1.º e último pontos = osteotomias). */
export function osteotomyPlanes(ctx: EditContext, pts: SurfacePoint[]): { planes: [OsteotomyPlane, OsteotomyPlane]; curve: Vec3[] } {
  if (pts.length < 2) throw new Error('Marque pelo menos os dois locais de osteotomia.');
  const curve = catmullRom(pts.map((q) => q.p), 1);
  const mk = (q: SurfacePoint, towards: Vec3): OsteotomyPlane => {
    let n = localBoneAxis(ctx, q.p, 14);
    if (dot(n, sub(towards, q.p)) < 0) n = scale(n, -1);
    // a normal do plano deve ficar perpendicular à direção vestibular
    const out = norm(sub(q.n, scale(n, dot(q.n, n))));
    return { p: q.p, n, out };
  };
  const a = mk(pts[0], curve[Math.min(curve.length - 1, 8)]);
  const b = mk(pts[pts.length - 1], curve[Math.max(0, curve.length - 9)]);
  return { planes: [a, b], curve };
}

function minDistToCurve(p: Vec3, curve: Vec3[]): number {
  let m = Infinity;
  for (const c of curve) {
    const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2;
    if (d < m) m = d;
  }
  return Math.sqrt(m);
}

export interface ResectionResult {
  diff: Diff;
  planes: [OsteotomyPlane, OsteotomyPlane];
  curve: Vec3[];
  lengthMm: number;
}

/**
 * Remove o osso entre os dois planos de osteotomia, ligado ao contorno marcado (crescimento a partir
 * do contorno, limitado pelos planos junto a cada osteotomia e por um raio à volta do contorno).
 */
export function resectSegment(ctx: EditContext, pts: SurfacePoint[], radius = 22, kerf = 1, restrict?: Uint8Array): ResectionResult {
  const { planes, curve } = osteotomyPlanes(ctx, pts);
  const [nx, ny, nz] = ctx.dims, sp = ctx.spacing, o = ctx.origin;
  const bone = new Set([LABEL_BONE, LABEL_RECON]);
  const pos = (id: number): Vec3 => {
    const i = id % nx, j = Math.floor(id / nx) % ny, k = Math.floor(id / (nx * ny));
    return [o[0] + i * sp[0], o[1] + j * sp[1], o[2] + k * sp[2]];
  };
  const admissible = (p: Vec3) => {
    for (const pl of planes) {
      const d = sub(p, pl.p);
      if (len(d) < radius + 15 && dot(d, pl.n) < kerf / 2) return false;
    }
    return minDistToCurve(p, curve) <= radius;
  };
  const visited = new Uint8Array(nx * ny * nz);
  const queue: number[] = [];
  // sementes: osso junto ao contorno, fora das zonas de corte
  for (let s = 0; s < curve.length; s += 2) {
    const c = curve[s];
    const ci = Math.round((c[0] - o[0]) / sp[0]), cj = Math.round((c[1] - o[1]) / sp[1]), ck = Math.round((c[2] - o[2]) / sp[2]);
    const R = Math.ceil(8 / sp[0]);
    for (let dk = -R; dk <= R; dk++)
      for (let dj = -R; dj <= R; dj++)
        for (let di = -R; di <= R; di++) {
          const i = ci + di, j = cj + dj, k = ck + dk;
          if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
          const id = i + nx * (j + ny * k);
          if (visited[id] || !bone.has(ctx.labels[id]) || (restrict && !restrict[id])) continue;
          if (!admissible(pos(id))) continue;
          visited[id] = 1;
          queue.push(id);
        }
  }
  for (let h = 0; h < queue.length; h++) {
    const id = queue[h];
    const i = id % nx, j = Math.floor(id / nx) % ny, k = Math.floor(id / (nx * ny));
    const nb = [i > 0 ? id - 1 : -1, i < nx - 1 ? id + 1 : -1, j > 0 ? id - nx : -1, j < ny - 1 ? id + nx : -1, k > 0 ? id - nx * ny : -1, k < nz - 1 ? id + nx * ny : -1];
    for (const q of nb) {
      if (q < 0 || visited[q] || !bone.has(ctx.labels[q]) || (restrict && !restrict[q])) continue;
      visited[q] = 1;
      if (admissible(pos(q))) queue.push(q);
    }
  }
  const idx = Int32Array.from(queue);
  const before = new Uint8Array(idx.length);
  for (let q = 0; q < idx.length; q++) {
    before[q] = ctx.labels[idx[q]];
    ctx.labels[idx[q]] = LABEL_NONE;
  }
  let L = 0;
  for (let i = 1; i < curve.length; i++) L += len(sub(curve[i], curve[i - 1]));
  return { diff: { indices: idx, before, after: new Uint8Array(idx.length) }, planes, curve, lengthMm: L };
}

// ---------------------------------------------------------------- grelha fina local (voxelização)

export interface FineGrid {
  origin: Vec3;
  h: number;
  dims: [number, number, number];
  f: Uint8Array;
}

export function fineGrid(lo: Vec3, hi: Vec3, h: number): FineGrid {
  const dims: [number, number, number] = [0, 1, 2].map((a) => Math.max(2, Math.ceil((hi[a] - lo[a]) / h) + 1)) as [number, number, number];
  if (dims[0] * dims[1] * dims[2] > 40e6) throw new Error('Região demasiado grande para a malha fina.');
  return { origin: lo, h, dims, f: new Uint8Array(dims[0] * dims[1] * dims[2]) };
}

export function gridMesh(g: FineGrid, smooth = 0.7, taubin = 4): MeshData {
  const fl = new Float32Array(g.f.length);
  for (let i = 0; i < fl.length; i++) fl[i] = g.f[i];
  const b = gaussianBlur3D(fl, g.dims, smooth);
  return taubinSmooth(surfaceNets(b, g.dims, 0.5, g.origin, [g.h, g.h, g.h]), taubin);
}

/** Distância (mm) ao osso, por interpolação na grelha de trabalho (distância local até maxMm). */
export function boneDistanceSampler(ctx: EditContext, bone: Uint8Array, lo: Vec3, hi: Vec3, maxMm: number) {
  const [nx, ny] = ctx.dims, sp = ctx.spacing, o = ctx.origin;
  const i0 = Math.max(0, Math.floor((lo[0] - o[0]) / sp[0]) - 2), i1 = Math.min(ctx.dims[0] - 1, Math.ceil((hi[0] - o[0]) / sp[0]) + 2);
  const j0 = Math.max(0, Math.floor((lo[1] - o[1]) / sp[1]) - 2), j1 = Math.min(ctx.dims[1] - 1, Math.ceil((hi[1] - o[1]) / sp[1]) + 2);
  const k0 = Math.max(0, Math.floor((lo[2] - o[2]) / sp[2]) - 2), k1 = Math.min(ctx.dims[2] - 1, Math.ceil((hi[2] - o[2]) / sp[2]) + 2);
  const bx = i1 - i0 + 1, by = j1 - j0 + 1, bz = k1 - k0 + 1;
  // distância com sinal aproximada: + fora do osso, − dentro (chanfro local, dois sentidos)
  const dOut = new Float32Array(bx * by * bz).fill(1e9);
  const dIn = new Float32Array(bx * by * bz).fill(1e9);
  let q = 0;
  for (let k = k0; k <= k1; k++)
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++, q++) {
        if (bone[i + nx * (j + ny * k)]) dOut[q] = 0;
        else dIn[q] = 0;
      }
  const offs: { dx: number; dy: number; dz: number; w: number; o: number }[] = [];
  for (let dz = -1; dz <= 0; dz++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (dz === 0 && (dy > 0 || (dy === 0 && dx >= 0))) continue;
        offs.push({ dx, dy, dz, w: Math.hypot(dx * sp[0], dy * sp[1], dz * sp[2]), o: dx + bx * (dy + by * dz) });
      }
  for (const d of [dOut, dIn]) {
    for (const fwd of [true, false]) {
      const sg = fwd ? 1 : -1;
      for (let kk = 0; kk < bz; kk++) {
        const k = fwd ? kk : bz - 1 - kk;
        for (let jj = 0; jj < by; jj++) {
          const j = fwd ? jj : by - 1 - jj;
          for (let ii = 0; ii < bx; ii++) {
            const i = fwd ? ii : bx - 1 - ii;
            const p = i + bx * (j + by * k);
            let best = d[p];
            if (best === 0) continue;
            for (const f of offs) {
              const a = i + sg * f.dx, b = j + sg * f.dy, c = k + sg * f.dz;
              if (a < 0 || a >= bx || b < 0 || b >= by || c < 0 || c >= bz) continue;
              const v = d[p + sg * f.o] + f.w;
              if (v < best) best = v;
            }
            d[p] = Math.min(best, maxMm);
          }
        }
      }
    }
  }
  // superfície a meio caminho entre o último voxel de osso e o primeiro de fora
  const sd = new Float32Array(bx * by * bz);
  const half = sp[0] / 2;
  for (let i = 0; i < sd.length; i++) sd[i] = dOut[i] > 0 ? dOut[i] - half : -(dIn[i] - half);
  return (p: Vec3): number => {
    const fx = (p[0] - o[0]) / sp[0] - i0, fy = (p[1] - o[1]) / sp[1] - j0, fz = (p[2] - o[2]) / sp[2] - k0;
    if (fx < 0 || fy < 0 || fz < 0 || fx > bx - 1 || fy > by - 1 || fz > bz - 1) return maxMm;
    const i = Math.min(bx - 2, Math.floor(fx)), j = Math.min(by - 2, Math.floor(fy)), k = Math.min(bz - 2, Math.floor(fz));
    const a = fx - i, b = fy - j, c = fz - k, s1 = bx, s2 = bx * by, oo = i + j * s1 + k * s2;
    const l00 = sd[oo] * (1 - a) + sd[oo + 1] * a, l10 = sd[oo + s1] * (1 - a) + sd[oo + s1 + 1] * a;
    const l01 = sd[oo + s2] * (1 - a) + sd[oo + s2 + 1] * a, l11 = sd[oo + s2 + s1] * (1 - a) + sd[oo + s2 + s1 + 1] * a;
    return (l00 * (1 - b) + l10 * b) * (1 - c) + (l01 * (1 - b) + l11 * b) * c;
  };
}

export interface GuideOptions {
  thickness?: number;
  clearance?: number;
  /** largura do guia de cada lado do corte (mm) */
  wing?: number;
  /** meia-altura da fenda (mm) */
  slotHalf?: number;
  slotWidth?: number;
  screwRadius?: number;
  h?: number;
  /** texto gravado na asa (ex.: «M1»); afastado do parafuso dessa asa */
  label?: string;
}

/**
 * Guia de corte para uma osteotomia: concha vestibular que copia a superfície do osso (negativo),
 * com fenda para a serra no plano de corte e furos para parafusos de fixação (2 no lado conservado,
 * 1 no lado ressecado).
 */
export function cuttingGuideMesh(ctx: EditContext, bone: Uint8Array, pl: OsteotomyPlane, o: GuideOptions = {}): { mesh: MeshData; screws: Vec3[] } {
  const t = o.thickness ?? 3, cl = o.clearance ?? 0.25, wing = o.wing ?? 12, sh = o.slotHalf ?? 9, sw = o.slotWidth ?? 1.2, sr = o.screwRadius ?? 0.9, h = o.h ?? 0.35;
  const n = pl.n, out = pl.out, v = norm(cross(n, out));
  const R = Math.max(wing, sh + 6) + 8;
  const lo: Vec3 = [pl.p[0] - R, pl.p[1] - R, pl.p[2] - R], hi: Vec3 = [pl.p[0] + R, pl.p[1] + R, pl.p[2] + R];
  const dist = boneDistanceSampler(ctx, bone, lo, hi, 12);
  const g = fineGrid(lo, hi, h);
  const label = o.label ? textStrokes(o.label, Math.min(4, wing - 3)) : null;
  const screws: Vec3[] = [];
  for (const [a, b] of [[-7, -6], [-7, 6], [7, 0]] as [number, number][]) screws.push(add(add(pl.p, scale(n, a)), scale(v, b)));
  const [gx, gy, gz] = g.dims;
  let q = 0;
  for (let k = 0; k < gz; k++)
    for (let j = 0; j < gy; j++)
      for (let i = 0; i < gx; i++, q++) {
        const p: Vec3 = [lo[0] + i * h, lo[1] + j * h, lo[2] + k * h];
        const d = sub(p, pl.p);
        const dn = dot(d, n), dv = dot(d, v), dout = dot(d, out);
        if (Math.abs(dn) > wing || Math.abs(dv) > sh + 5 || dout < -4) continue;
        const bd = dist(p);
        if (bd < cl || bd > cl + t) continue;
        if (Math.abs(dn) <= sw / 2 && Math.abs(dv) <= sh) continue; // fenda
        let hole = false;
        for (const s of screws) {
          const ds = sub(p, s);
          const along = dot(ds, out);
          if (len(sub(ds, scale(out, along))) <= sr) hole = true;
        }
        if (hole) continue;
        // texto escavado na face exterior da asa (+n), legível de fora
        if (label && bd > cl + t - 0.8 && dn > 1.2 && strokeDistance(label, dv + 8, dn - wing / 2 - 0.6) <= 0.45) continue;
        g.f[q] = 1;
      }
  return { mesh: gridMesh(g, 0.6, 3), screws };
}

export interface PlateOptions {
  width?: number;
  thickness?: number;
  holeSpacing?: number;
  holeRadius?: number;
  /** prolongamento sobre cada coto (mm) */
  stump?: number;
  h?: number;
}

export interface PlateResult {
  mesh: MeshData;
  holes: Vec3[];
  /** direção de cada parafuso (para dentro do osso) */
  holeDirs: Vec3[];
  lengthMm: number;
  centerline: Vec3[];
}

/**
 * Placa de reconstrução moldada à superfície vestibular (osso + reconstrução), do coto proximal ao
 * distal, com furos a intervalos regulares. Gerada por varrimento de uma secção retangular.
 */
export function plateMesh(ctx: EditContext, pts: SurfacePoint[], planes: [OsteotomyPlane, OsteotomyPlane], o: PlateOptions = {}): PlateResult {
  const w = o.width ?? 7, t = o.thickness ?? 2.4, hs = o.holeSpacing ?? 7, hr = o.holeRadius ?? 1.2, stump = o.stump ?? 30, h = o.h ?? 0.3;
  const pick = { pickable: new Set([LABEL_BONE, LABEL_RECON]) };
  const [a, b] = planes;
  // contorno: coto proximal → pontos marcados → coto distal (prolongamento ao longo do eixo do osso)
  const ext0 = add(a.p, scale(a.n, -stump)), ext1 = add(b.p, scale(b.n, -stump));
  const ctrl = [ext0, ...pts.map((q) => q.p), ext1];
  const outs = [a.out, ...pts.map((q) => q.n), b.out];
  const raw = catmullRom(ctrl, 1);
  // normal exterior interpolada ao longo do contorno
  const segLens = ctrl.slice(1).map((p, i) => len(sub(p, ctrl[i])));
  const total = segLens.reduce((x, y) => x + y, 0);
  const outAt = (s: number): Vec3 => {
    let acc = 0;
    for (let i = 0; i < segLens.length; i++) {
      if (s <= acc + segLens[i] || i === segLens.length - 1) {
        const f = Math.max(0, Math.min(1, (s - acc) / (segLens[i] || 1)));
        return norm(add(scale(outs[i], 1 - f), scale(outs[i + 1], f)));
      }
      acc += segLens[i];
    }
    return outs[0];
  };
  // projeta cada amostra na superfície óssea
  let s = 0;
  const center: Vec3[] = [];
  const normals: Vec3[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (i > 0) s += len(sub(raw[i], raw[i - 1]));
    const u = outAt((s / Math.max(1e-6, raw.reduce((x, _p, k) => (k ? x + len(sub(raw[k], raw[k - 1])) : 0), 0))) * total);
    const hit = raymarch(ctx, add(raw[i], scale(u, 25)), scale(u, -1), pick);
    if (!hit || len(sub(hit.p, raw[i])) > 30) continue;
    const nrm = surfaceNormal(ctx, hit.p, pick.pickable);
    center.push(hit.p);
    normals.push(dot(nrm, u) > 0 ? nrm : u);
  }
  if (center.length < 5) throw new Error('Não foi possível assentar a placa na superfície óssea.');
  // suaviza o contorno e as normais (a placa não acompanha irregularidades < 3 mm)
  for (let it = 0; it < 8; it++)
    for (let i = 1; i < center.length - 1; i++) {
      center[i] = scale(add(add(center[i - 1], center[i + 1]), scale(center[i], 2)), 0.25);
      normals[i] = norm(add(add(normals[i - 1], normals[i + 1]), scale(normals[i], 2)));
    }
  // reamostra a cada 0,25 mm
  const C: Vec3[] = [center[0]], N: Vec3[] = [normals[0]];
  for (let i = 1; i < center.length; i++) {
    const L = len(sub(center[i], center[i - 1]));
    const m = Math.max(1, Math.ceil(L / 0.25));
    for (let k = 1; k <= m; k++) {
      const f = k / m;
      C.push(add(scale(center[i - 1], 1 - f), scale(center[i], f)));
      N.push(norm(add(scale(normals[i - 1], 1 - f), scale(normals[i], f))));
    }
  }
  const arc = [0];
  for (let i = 1; i < C.length; i++) arc.push(arc[i - 1] + len(sub(C[i], C[i - 1])));
  const L = arc[arc.length - 1];
  // furos a cada hs mm, evitando a zona dos cortes
  const holes: Vec3[] = [];
  const holeN: Vec3[] = [];
  for (let sh = hs / 2; sh < L; sh += hs) {
    const i = Math.max(0, arc.findIndex((x) => x >= sh));
    const c = C[i];
    if (len(sub(c, a.p)) < 4 || len(sub(c, b.p)) < 4) continue;
    holes.push(add(c, scale(N[i], t / 2 + 0.2)));
    holeN.push(N[i]);
  }
  // voxelização por carimbo da secção ao longo do contorno
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const c of C)
    for (let q = 0; q < 3; q++) {
      lo[q] = Math.min(lo[q], c[q] - w);
      hi[q] = Math.max(hi[q], c[q] + w);
    }
  const g = fineGrid(lo, hi, h);
  const [gx, gy] = g.dims;
  for (let i = 0; i < C.length; i++) {
    const T = norm(sub(C[Math.min(C.length - 1, i + 1)], C[Math.max(0, i - 1)]));
    const Nn = N[i];
    const B = norm(cross(T, Nn));
    const base = add(C[i], scale(Nn, 0.2)); // 0,2 mm acima do osso
    for (let bw = -w / 2; bw <= w / 2; bw += h * 0.7)
      for (let bt = 0; bt <= t; bt += h * 0.7) {
        const p = add(add(base, scale(B, bw)), scale(Nn, bt));
        const gi = Math.round((p[0] - lo[0]) / h), gj = Math.round((p[1] - lo[1]) / h), gk = Math.round((p[2] - lo[2]) / h);
        if (gi < 0 || gj < 0 || gk < 0 || gi >= gx || gj >= gy || gk >= g.dims[2]) continue;
        g.f[gi + gx * (gj + gy * gk)] = 1;
      }
  }
  // furos
  for (let hI = 0; hI < holes.length; hI++) {
    const c = holes[hI];
    const r = Math.ceil((hr + t) / h);
    const ci = Math.round((c[0] - lo[0]) / h), cj = Math.round((c[1] - lo[1]) / h), ck = Math.round((c[2] - lo[2]) / h);
    const Nn = holeN[hI];
    for (let dk = -r; dk <= r; dk++)
      for (let dj = -r; dj <= r; dj++)
        for (let di = -r; di <= r; di++) {
          const gi = ci + di, gj = cj + dj, gk = ck + dk;
          if (gi < 0 || gj < 0 || gk < 0 || gi >= gx || gj >= gy || gk >= g.dims[2]) continue;
          const d: Vec3 = [di * h, dj * h, dk * h];
          const along = dot(d, Nn);
          if (len(sub(d, scale(Nn, along))) <= hr) g.f[gi + gx * (gj + gy * gk)] = 0;
        }
  }
  return { mesh: gridMesh(g, 0.55, 3), holes, holeDirs: holeN.map((n) => scale(n, -1)), lengthMm: L, centerline: C.filter((_, i) => i % 8 === 0) };
}

/** Voxeliza segmentos de fíbula (cilindros com cortes oblíquos) como "reconstrução". */
export function voxelizeSegments(ctx: EditContext, joints: Vec3[], radius: number): Diff {
  const [nx, ny, nz] = ctx.dims, sp = ctx.spacing, o = ctx.origin;
  const dirs = joints.slice(1).map((p, i) => norm(sub(p, joints[i])));
  const idx: number[] = [], bef: number[] = [];
  for (let sI = 0; sI < dirs.length; sI++) {
    const A = joints[sI], B = joints[sI + 1], d = dirs[sI];
    const nA = sI === 0 ? d : norm(add(dirs[sI - 1], d));
    const nB = sI === dirs.length - 1 ? d : norm(add(d, dirs[sI + 1]));
    const lo = [0, 1, 2].map((q) => Math.min(A[q], B[q]) - radius - 2), hi = [0, 1, 2].map((q) => Math.max(A[q], B[q]) + radius + 2);
    for (let k = Math.max(0, Math.floor((lo[2] - o[2]) / sp[2])); k <= Math.min(nz - 1, Math.ceil((hi[2] - o[2]) / sp[2])); k++)
      for (let j = Math.max(0, Math.floor((lo[1] - o[1]) / sp[1])); j <= Math.min(ny - 1, Math.ceil((hi[1] - o[1]) / sp[1])); j++)
        for (let i = Math.max(0, Math.floor((lo[0] - o[0]) / sp[0])); i <= Math.min(nx - 1, Math.ceil((hi[0] - o[0]) / sp[0])); i++) {
          const p: Vec3 = [o[0] + i * sp[0], o[1] + j * sp[1], o[2] + k * sp[2]];
          const ap = sub(p, A);
          const along = dot(ap, d);
          if (len(sub(ap, scale(d, along))) > radius) continue;
          if (dot(sub(p, A), nA) < 0 || dot(sub(p, B), nB) > 0) continue;
          const id = i + nx * (j + ny * k);
          if (ctx.labels[id] === LABEL_RECON) continue;
          idx.push(id);
          bef.push(ctx.labels[id]);
          ctx.labels[id] = LABEL_RECON;
        }
  }
  return { indices: Int32Array.from(idx), before: Uint8Array.from(bef), after: new Uint8Array(idx.length).fill(LABEL_RECON) };
}
