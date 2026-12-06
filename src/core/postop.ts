/**
 * Controlo de qualidade: comparação do plano (osso planeado + reconstrução) com a TAC pós-operatória
 * registada na grelha da TAC pré-operatória. Para cada ponto da superfície planeada, a distância (com
 * sinal) à superfície óssea real: + o osso real fica aquém do plano, − o osso real excede o plano.
 */
import { LABEL_BONE, LABEL_RECON } from './labels';
import { distanceTransform } from './lineOps';
import { surfaceNets, taubinSmooth, type MeshData } from './surfaceNets';
import { gaussianBlur3D, type Dims, type Vec3 } from './volume';

export interface PostopOptions {
  /** limiar de osso na TAC pós-operatória (HU) */
  boneHU: number;
  /** acima deste valor é metal (placa/parafusos), excluído do osso (HU) */
  metalHU: number;
  /** margem à volta da zona operada (mm) */
  marginMm: number;
}

export interface DeviationStats {
  n: number;
  meanAbs: number;
  rms: number;
  p95: number;
  max: number;
  /** % de pontos a ≤ 1 / 2 mm */
  within1: number;
  within2: number;
  /** média com sinal (+ osso aquém do plano) */
  meanSigned: number;
}

export interface PostopRegion {
  name: string;
  stats: DeviationStats;
}

export interface PostopResult {
  mesh: MeshData & { colors: Float32Array };
  /** desvio (mm) por vértice */
  dev: Float32Array;
  overall: DeviationStats;
  regions: PostopRegion[];
  /** sobreposição volumétrica do osso planeado e real na zona operada */
  dice: number;
  plannedCm3: number;
  actualCm3: number;
  metalCm3: number;
  /** caixa analisada */
  lo: Vec3;
  hi: Vec3;
}

export function deviationStats(d: ArrayLike<number>): DeviationStats {
  const n = d.length;
  if (!n) return { n: 0, meanAbs: NaN, rms: NaN, p95: NaN, max: NaN, within1: NaN, within2: NaN, meanSigned: NaN };
  let sa = 0, s2 = 0, ss = 0, w1 = 0, w2 = 0, mx = 0;
  const abs = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.abs(d[i]);
    abs[i] = a;
    sa += a;
    s2 += a * a;
    ss += d[i];
    if (a <= 1) w1++;
    if (a <= 2) w2++;
    if (a > mx) mx = a;
  }
  abs.sort();
  return { n, meanAbs: sa / n, rms: Math.sqrt(s2 / n), p95: abs[Math.min(n - 1, Math.floor(n * 0.95))], max: mx, within1: (100 * w1) / n, within2: (100 * w2) / n, meanSigned: ss / n };
}

/** Cor divergente: azul (osso real excede) → verde (0) → vermelho (osso real aquém), saturada em ±lim. */
export function deviationColor(d: number, lim: number): [number, number, number] {
  const t = Math.max(-1, Math.min(1, d / lim));
  const ok = Math.max(0, 1 - Math.abs(t) * 1.6);
  if (t >= 0) return [0.15 + 0.85 * t, 0.25 + 0.55 * ok, 0.2 * (1 - t)];
  return [0.15 * (1 + t), 0.25 + 0.55 * ok, 0.2 - 0.8 * t];
}

export interface PostopInput {
  labels: Uint8Array;
  dims: Dims;
  spacing: Vec3;
  origin: Vec3;
  /** TAC pós-operatória já na grelha da pré-operatória */
  post: Float32Array;
  /** voxels alterados pelo plano (para delimitar a zona operada); vazio = todo o osso */
  edited: Int32Array[];
  /** regiões nomeadas a analisar à parte (pontos de referência e raio) */
  regions?: { name: string; center: Vec3; radiusMm: number }[];
  /** limite da escala de cores (mm) */
  colorLimit?: number;
}

export function comparePostop(inp: PostopInput, o: PostopOptions): PostopResult {
  const { labels, dims, spacing: sp, origin } = inp;
  const [nx, ny] = dims;
  // 1) caixa: zona operada + margem (ou todo o osso planeado)
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const grow = (id: number) => {
    const i = id % nx, j = Math.floor(id / nx) % ny, k = Math.floor(id / (nx * ny));
    if (i < lo[0]) lo[0] = i;
    if (j < lo[1]) lo[1] = j;
    if (k < lo[2]) lo[2] = k;
    if (i > hi[0]) hi[0] = i;
    if (j > hi[1]) hi[1] = j;
    if (k > hi[2]) hi[2] = k;
  };
  for (const e of inp.edited) for (let q = 0; q < e.length; q++) grow(e[q]);
  if (!Number.isFinite(lo[0])) for (let id = 0; id < labels.length; id++) if (labels[id] === LABEL_BONE || labels[id] === LABEL_RECON) grow(id);
  if (!Number.isFinite(lo[0])) throw new Error('Sem osso no plano para comparar.');
  const m = [0, 1, 2].map((a) => Math.ceil(o.marginMm / sp[a]));
  lo = lo.map((x, a) => Math.max(0, x - m[a]));
  hi = hi.map((x, a) => Math.min(dims[a] - 1, x + m[a]));
  const bd: Dims = [hi[0] - lo[0] + 1, hi[1] - lo[1] + 1, hi[2] - lo[2] + 1];
  const bn = bd[0] * bd[1] * bd[2];
  if (bn > 60e6) throw new Error('Zona demasiado grande: reduza a margem.');
  const planned = new Uint8Array(bn), actual = new Uint8Array(bn), notActual = new Uint8Array(bn);
  const recon = new Uint8Array(bn);
  let nP = 0, nA = 0, nMetal = 0, inter = 0;
  let q = 0;
  for (let k = lo[2]; k <= hi[2]; k++)
    for (let j = lo[1]; j <= hi[1]; j++)
      for (let i = lo[0]; i <= hi[0]; i++, q++) {
        const id = i + nx * (j + ny * k);
        const l = labels[id];
        if (l === LABEL_BONE || l === LABEL_RECON) {
          planned[q] = 1;
          nP++;
          if (l === LABEL_RECON) recon[q] = 1;
        }
        const v = inp.post[id];
        if (v >= o.metalHU) nMetal++;
        if (v >= o.boneHU && v < o.metalHU) {
          actual[q] = 1;
          nA++;
          if (planned[q]) inter++;
        } else notActual[q] = 1;
      }
  // 2) distância com sinal à superfície óssea real
  const dOut = distanceTransform(actual, bd, sp, 20);
  const dIn = distanceTransform(notActual, bd, sp, 20);
  const sd = new Float32Array(bn);
  const half = sp[0] / 2;
  for (let i = 0; i < bn; i++) sd[i] = dOut[i] > 0 ? dOut[i] - half : -(dIn[i] - half);
  const sample = (p: Vec3): number => {
    const fx = (p[0] - origin[0]) / sp[0] - lo[0], fy = (p[1] - origin[1]) / sp[1] - lo[1], fz = (p[2] - origin[2]) / sp[2] - lo[2];
    const i = Math.max(0, Math.min(bd[0] - 2, Math.floor(fx))), j = Math.max(0, Math.min(bd[1] - 2, Math.floor(fy))), k = Math.max(0, Math.min(bd[2] - 2, Math.floor(fz)));
    const a = Math.max(0, Math.min(1, fx - i)), b = Math.max(0, Math.min(1, fy - j)), c = Math.max(0, Math.min(1, fz - k));
    const s1 = bd[0], s2 = bd[0] * bd[1], oo = i + j * s1 + k * s2;
    const l00 = sd[oo] * (1 - a) + sd[oo + 1] * a, l10 = sd[oo + s1] * (1 - a) + sd[oo + s1 + 1] * a;
    const l01 = sd[oo + s2] * (1 - a) + sd[oo + s2 + 1] * a, l11 = sd[oo + s2 + s1] * (1 - a) + sd[oo + s2 + s1 + 1] * a;
    return (l00 * (1 - b) + l10 * b) * (1 - c) + (l01 * (1 - b) + l11 * b) * c;
  };
  // 3) superfície planeada
  const fl = new Float32Array(bn);
  for (let i = 0; i < bn; i++) fl[i] = planned[i];
  const loW: Vec3 = [origin[0] + lo[0] * sp[0], origin[1] + lo[1] * sp[1], origin[2] + lo[2] * sp[2]];
  const mesh = taubinSmooth(surfaceNets(gaussianBlur3D(fl, bd, 0.6), bd, 0.5, loW, sp), 4);
  const nv = mesh.positions.length / 3;
  const dev = new Float32Array(nv);
  const colors = new Float32Array(nv * 3);
  const lim = inp.colorLimit ?? 4;
  // vértices nos bordos da caixa (corte artificial) não contam
  const all: number[] = [], rec: number[] = [], nat: number[] = [];
  const regVals: number[][] = (inp.regions ?? []).map(() => []);
  for (let v = 0; v < nv; v++) {
    const p: Vec3 = [mesh.positions[3 * v], mesh.positions[3 * v + 1], mesh.positions[3 * v + 2]];
    const d = sample(p);
    dev[v] = d;
    const c = deviationColor(d, lim);
    colors.set(c, 3 * v);
    const fi = (p[0] - loW[0]) / sp[0], fj = (p[1] - loW[1]) / sp[1], fk = (p[2] - loW[2]) / sp[2];
    const edge = fi < 1.5 || fj < 1.5 || fk < 1.5 || fi > bd[0] - 2.5 || fj > bd[1] - 2.5 || fk > bd[2] - 2.5;
    if (edge) continue;
    all.push(d);
    // reconstrução (fíbula, espelho) vs osso nativo
    const ri = Math.round(fi - mesh.normals[3 * v] * 0.7), rj = Math.round(fj - mesh.normals[3 * v + 1] * 0.7), rk = Math.round(fk - mesh.normals[3 * v + 2] * 0.7);
    const rid = Math.max(0, Math.min(bd[0] - 1, ri)) + bd[0] * (Math.max(0, Math.min(bd[1] - 1, rj)) + bd[1] * Math.max(0, Math.min(bd[2] - 1, rk)));
    if (recon[rid]) {
      rec.push(d);
    } else nat.push(d);
    (inp.regions ?? []).forEach((r, i) => {
      if ((p[0] - r.center[0]) ** 2 + (p[1] - r.center[1]) ** 2 + (p[2] - r.center[2]) ** 2 <= r.radiusMm ** 2) regVals[i].push(d);
    });
  }
  const regions: PostopRegion[] = [];
  if (rec.length) regions.push({ name: 'Reconstrução (fíbula / espelho)', stats: deviationStats(rec) });
  if (rec.length && nat.length) regions.push({ name: 'Osso nativo', stats: deviationStats(nat) });
  (inp.regions ?? []).forEach((r, i) => regVals[i].length && regions.push({ name: r.name, stats: deviationStats(regVals[i]) }));
  const vox = (sp[0] * sp[1] * sp[2]) / 1000;
  return {
    mesh: { ...mesh, colors },
    dev,
    overall: deviationStats(all),
    regions,
    dice: nP + nA ? (2 * inter) / (nP + nA) : 0,
    plannedCm3: nP * vox,
    actualCm3: nA * vox,
    metalCm3: nMetal * vox,
    lo: loW,
    hi: [origin[0] + hi[0] * sp[0], origin[1] + hi[1] * sp[1], origin[2] + hi[2] * sp[2]],
  };
}

export interface ImplantDeviation {
  /** desvio da plataforma e do ápex (mm) e do eixo (graus) */
  entryMm: number;
  apexMm: number;
  angleDeg: number;
  /** profundidade: + mais fundo do que o planeado (mm) */
  depthMm: number;
}

/**
 * Posição real de um implante (metal na TAC pós-operatória, perto do planeado): eixo principal dos
 * voxels de metal num cilindro à volta do eixo planeado, comparado com o plano.
 */
export function implantDeviation(
  post: Float32Array, dims: Dims, spacing: Vec3, origin: Vec3,
  planned: { p: Vec3; axis: Vec3; length: number }, metalHU: number, searchMm = 5,
): ImplantDeviation | null {
  const [nx, ny, nz] = dims;
  const a = planned.axis;
  const pts: Vec3[] = [];
  const R = planned.length + searchMm + 4;
  const c: Vec3 = [planned.p[0] + a[0] * planned.length / 2, planned.p[1] + a[1] * planned.length / 2, planned.p[2] + a[2] * planned.length / 2];
  const i0 = Math.max(0, Math.floor((c[0] - R - origin[0]) / spacing[0])), i1 = Math.min(nx - 1, Math.ceil((c[0] + R - origin[0]) / spacing[0]));
  const j0 = Math.max(0, Math.floor((c[1] - R - origin[1]) / spacing[1])), j1 = Math.min(ny - 1, Math.ceil((c[1] + R - origin[1]) / spacing[1]));
  const k0 = Math.max(0, Math.floor((c[2] - R - origin[2]) / spacing[2])), k1 = Math.min(nz - 1, Math.ceil((c[2] + R - origin[2]) / spacing[2]));
  for (let k = k0; k <= k1; k++)
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        if (post[i + nx * (j + ny * k)] < metalHU) continue;
        const p: Vec3 = [origin[0] + i * spacing[0], origin[1] + j * spacing[1], origin[2] + k * spacing[2]];
        const d: Vec3 = [p[0] - planned.p[0], p[1] - planned.p[1], p[2] - planned.p[2]];
        const along = d[0] * a[0] + d[1] * a[1] + d[2] * a[2];
        if (along < -searchMm - 2 || along > planned.length + searchMm) continue;
        const radial = Math.hypot(d[0] - a[0] * along, d[1] - a[1] * along, d[2] - a[2] * along);
        if (radial <= searchMm) pts.push(p);
      }
  if (pts.length < 6) return null;
  const m: Vec3 = [0, 0, 0];
  for (const p of pts) for (let q = 0; q < 3; q++) m[q] += p[q] / pts.length;
  const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const p of pts) for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) C[3 * r + s] += (p[r] - m[r]) * (p[s] - m[s]);
  let v: Vec3 = [a[0], a[1], a[2]];
  for (let it = 0; it < 50; it++) {
    const w: Vec3 = [C[0] * v[0] + C[1] * v[1] + C[2] * v[2], C[3] * v[0] + C[4] * v[1] + C[5] * v[2], C[6] * v[0] + C[7] * v[1] + C[8] * v[2]];
    const l = Math.hypot(w[0], w[1], w[2]) || 1;
    v = [w[0] / l, w[1] / l, w[2] / l];
  }
  if (v[0] * a[0] + v[1] * a[1] + v[2] * a[2] < 0) v = [-v[0], -v[1], -v[2]];
  // extremos ao longo do eixo real
  let tmin = Infinity, tmax = -Infinity;
  for (const p of pts) {
    const t = (p[0] - m[0]) * v[0] + (p[1] - m[1]) * v[1] + (p[2] - m[2]) * v[2];
    tmin = Math.min(tmin, t);
    tmax = Math.max(tmax, t);
  }
  const half = spacing[0] / 2;
  const entry: Vec3 = [m[0] + v[0] * (tmin + half), m[1] + v[1] * (tmin + half), m[2] + v[2] * (tmin + half)];
  const ap: Vec3 = [m[0] + v[0] * (tmax - half), m[1] + v[1] * (tmax - half), m[2] + v[2] * (tmax - half)];
  const pApex: Vec3 = [planned.p[0] + a[0] * planned.length, planned.p[1] + a[1] * planned.length, planned.p[2] + a[2] * planned.length];
  const dist = (x: Vec3, y: Vec3) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
  const cosA = Math.min(1, Math.abs(v[0] * a[0] + v[1] * a[1] + v[2] * a[2]));
  return {
    entryMm: dist(entry, planned.p),
    apexMm: dist(ap, pApex),
    angleDeg: (Math.acos(cosA) * 180) / Math.PI,
    depthMm: (ap[0] - pApex[0]) * a[0] + (ap[1] - pApex[1]) * a[1] + (ap[2] - pApex[2]) * a[2],
  };
}
