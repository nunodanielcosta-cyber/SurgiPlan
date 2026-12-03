/**
 * Registo para navegação e realidade aumentada:
 *  - registo rígido por pares de pontos (Horn/quaterniões) com FRE por ponto;
 *  - pose da câmara a partir de correspondências 2D–3D: DLT (≥ 6 pontos, intrínsecos desconhecidos)
 *    e PnP iterativo (≥ 4 pontos, distância focal conhecida/estimada).
 */
import type { Vec3 } from './volume';

export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** Valores e vetores próprios de uma matriz simétrica n×n (Jacobi). Vetores nas colunas de V. */
export function symEig(Ain: number[][]): { values: number[]; vectors: number[][] } {
  const n = Ain.length;
  const A = Ain.map((r) => r.slice());
  const V: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += A[p][q] ** 2;
    if (off < 1e-22) break;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(A[p][q]) < 1e-300) continue;
        const th = (A[q][q] - A[p][p]) / (2 * A[p][q]);
        const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = A[k][p], akq = A[k][q];
          A[k][p] = c * akp - s * akq;
          A[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = A[p][k], aqk = A[q][k];
          A[p][k] = c * apk - s * aqk;
          A[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = V[k][p], vkq = V[k][q];
          V[k][p] = c * vkp - s * vkq;
          V[k][q] = s * vkp + c * vkq;
        }
      }
  }
  return { values: A.map((r, i) => r[i]), vectors: V };
}

export interface RigidResult {
  /** rotação (linha a linha) e translação: q = R·p + t */
  R: Mat3;
  t: Vec3;
  /** erro de registo (FRE) por ponto e RMS (mm) */
  residuals: number[];
  rms: number;
}

export const applyRigid = (R: Mat3, t: Vec3, p: Vec3): Vec3 => [
  R[0] * p[0] + R[1] * p[1] + R[2] * p[2] + t[0],
  R[3] * p[0] + R[4] * p[1] + R[5] * p[2] + t[1],
  R[6] * p[0] + R[7] * p[1] + R[8] * p[2] + t[2],
];

/** Registo rígido ótimo (mínimos quadrados) de src para dst (método de Horn). */
export function rigidRegister(src: Vec3[], dst: Vec3[]): RigidResult {
  const n = src.length;
  if (n < 3 || dst.length !== n) throw new Error('São precisos pelo menos 3 pares de pontos.');
  const cs: Vec3 = [0, 0, 0], cd: Vec3 = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) {
    cs[a] += src[i][a] / n;
    cd[a] += dst[i][a] / n;
  }
  const S = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++)
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) S[a * 3 + b] += (src[i][a] - cs[a]) * (dst[i][b] - cd[b]);
  const [Sxx, Sxy, Sxz, Syx, Syy, Syz, Szx, Szy, Szz] = S;
  const N = [
    [Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx],
    [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz],
    [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy],
    [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz],
  ];
  const { values, vectors } = symEig(N);
  let k = 0;
  for (let i = 1; i < 4; i++) if (values[i] > values[k]) k = i;
  const [w, x, y, z] = [vectors[0][k], vectors[1][k], vectors[2][k], vectors[3][k]];
  const R: Mat3 = [
    w * w + x * x - y * y - z * z, 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), w * w - x * x + y * y - z * z, 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), w * w - x * x - y * y + z * z,
  ];
  const Rc = applyRigid(R, [0, 0, 0], cs);
  const t: Vec3 = [cd[0] - Rc[0], cd[1] - Rc[1], cd[2] - Rc[2]];
  const residuals = src.map((p, i) => {
    const q = applyRigid(R, t, p);
    return Math.hypot(q[0] - dst[i][0], q[1] - dst[i][1], q[2] - dst[i][2]);
  });
  const rms = Math.sqrt(residuals.reduce((s, r) => s + r * r, 0) / n);
  return { R, t, residuals, rms };
}

/**
 * Estimativa do erro no alvo (TRE) de Fitzpatrick: TRE² ≈ FLE²/N · (1 + 1/3 Σ d_k²/f_k²),
 * com d_k a distância do alvo ao eixo principal k da configuração de pontos e f_k a dispersão nesse eixo.
 */
export function estimateTRE(fiducials: Vec3[], target: Vec3, fleMm: number): number {
  const n = fiducials.length;
  const c: Vec3 = [0, 0, 0];
  for (const p of fiducials) for (let a = 0; a < 3; a++) c[a] += p[a] / n;
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of fiducials) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[a][b] += (p[a] - c[a]) * (p[b] - c[b]);
  const { values, vectors } = symEig(C);
  const d: Vec3 = [target[0] - c[0], target[1] - c[1], target[2] - c[2]];
  let sum = 0;
  for (let k = 0; k < 3; k++) {
    const ax: Vec3 = [vectors[0][k], vectors[1][k], vectors[2][k]];
    const proj = d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2];
    const dk2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2 - proj * proj;
    const fk2 = Math.max(values[(k + 1) % 3] + values[(k + 2) % 3], 1e-9) / n;
    sum += dk2 / fk2;
  }
  return Math.sqrt((fleMm * fleMm) / n * (1 + sum / 3));
}

// ---------------------------------------------------------------- câmara
export interface CameraPose {
  /** intrínsecos em píxeis da imagem */
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  /** extrínsecos (convenção OpenCV: x direita, y para baixo, z para a frente): Xc = R·X + t */
  R: Mat3;
  t: Vec3;
  /** erro de reprojeção RMS (px) */
  rms: number;
}

export function project(p: CameraPose, X: Vec3): [number, number] {
  const c = applyRigid(p.R, p.t, X);
  return [p.fx * (c[0] / c[2]) + p.cx, p.fy * (c[1] / c[2]) + p.cy];
}

function reprojRms(p: CameraPose, X: Vec3[], x: [number, number][]) {
  let s = 0;
  for (let i = 0; i < X.length; i++) {
    const q = project(p, X[i]);
    s += (q[0] - x[i][0]) ** 2 + (q[1] - x[i][1]) ** 2;
  }
  return Math.sqrt(s / X.length);
}

/** DLT: matriz de projeção 3×4 a partir de ≥ 6 correspondências e decomposição em K·[R|t]. */
export function cameraDLT(X: Vec3[], x: [number, number][]): CameraPose {
  const n = X.length;
  if (n < 6) throw new Error('O DLT precisa de pelo menos 6 pontos.');
  // normalização (Hartley)
  const m3: Vec3 = [0, 0, 0], m2 = [0, 0];
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) m3[a] += X[i][a] / n;
    m2[0] += x[i][0] / n;
    m2[1] += x[i][1] / n;
  }
  let s3 = 0, s2 = 0;
  for (let i = 0; i < n; i++) {
    s3 += Math.hypot(X[i][0] - m3[0], X[i][1] - m3[1], X[i][2] - m3[2]) / n;
    s2 += Math.hypot(x[i][0] - m2[0], x[i][1] - m2[1]) / n;
  }
  const k3 = Math.sqrt(3) / s3, k2 = Math.SQRT2 / s2;
  const AtA = Array.from({ length: 12 }, () => new Array(12).fill(0));
  for (let i = 0; i < n; i++) {
    const P = [(X[i][0] - m3[0]) * k3, (X[i][1] - m3[1]) * k3, (X[i][2] - m3[2]) * k3, 1];
    const u = (x[i][0] - m2[0]) * k2, v = (x[i][1] - m2[1]) * k2;
    const r1 = [...P, 0, 0, 0, 0, ...P.map((q) => -u * q)];
    const r2 = [0, 0, 0, 0, ...P, ...P.map((q) => -v * q)];
    for (const r of [r1, r2]) for (let a = 0; a < 12; a++) for (let b = 0; b < 12; b++) AtA[a][b] += r[a] * r[b];
  }
  const { values, vectors } = symEig(AtA);
  let k = 0;
  for (let i = 1; i < 12; i++) if (values[i] < values[k]) k = i;
  const pn = vectors.map((r) => r[k]);
  // desnormaliza: P = T2⁻¹ · Pn · T3
  const Pn = [pn.slice(0, 4), pn.slice(4, 8), pn.slice(8, 12)];
  const T3 = [[k3, 0, 0, -k3 * m3[0]], [0, k3, 0, -k3 * m3[1]], [0, 0, k3, -k3 * m3[2]], [0, 0, 0, 1]];
  const T2i = [[1 / k2, 0, m2[0]], [0, 1 / k2, m2[1]], [0, 0, 1]];
  const tmp = Pn.map((r) => [0, 1, 2, 3].map((c) => r.reduce((s, v, j) => s + v * T3[j][c], 0)));
  const Pm = T2i.map((r) => [0, 1, 2, 3].map((c) => r.reduce((s, v, j) => s + v * tmp[j][c], 0)));
  // M = K·R (RQ por Gram-Schmidt nas linhas, a partir da última)
  const M = Pm.map((r) => r.slice(0, 3));
  const sign = Math.sign(det3(M)) || 1;
  const Ms = M.map((r) => r.map((v) => v * sign));
  const p4 = Pm.map((r) => r[3] * sign);
  const m3r = Ms[2];
  const l3 = Math.hypot(...m3r);
  const r3 = m3r.map((v) => v / l3);
  const cy = dot3(Ms[1], r3);
  const r2raw = Ms[1].map((v, i) => v - cy * r3[i]);
  const fy = Math.hypot(...r2raw);
  const r2 = r2raw.map((v) => v / fy);
  const cx = dot3(Ms[0], r3);
  const skew = dot3(Ms[0], r2);
  const r1raw = Ms[0].map((v, i) => v - cx * r3[i] - skew * r2[i]);
  const fx = Math.hypot(...r1raw);
  const r1 = r1raw.map((v) => v / fx);
  // escala: K[2][2] = l3
  const K = [[fx / l3, skew / l3, cx / l3], [0, fy / l3, cy / l3], [0, 0, 1]];
  // t = K⁻¹ · p4 / l3
  const pv = p4.map((v) => v / l3);
  const tz = pv[2];
  const ty = (pv[1] - K[1][2] * tz) / K[1][1];
  const tx = (pv[0] - K[0][1] * ty - K[0][2] * tz) / K[0][0];
  const pose: CameraPose = {
    fx: K[0][0], fy: K[1][1], cx: K[0][2], cy: K[1][2],
    R: [...r1, ...r2, ...r3] as Mat3,
    t: [tx, ty, tz],
    rms: 0,
  };
  pose.rms = reprojRms(pose, X, x);
  return pose;
}

const dot3 = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const det3 = (m: number[][]) =>
  m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);

/** Rotação a partir de um vetor de rotação (Rodrigues). */
export function rodrigues(w: Vec3): Mat3 {
  const th = Math.hypot(...w);
  if (th < 1e-12) return [1, -w[2], w[1], w[2], 1, -w[0], -w[1], w[0], 1];
  const [x, y, z] = w.map((v) => v / th);
  const c = Math.cos(th), s = Math.sin(th), C = 1 - c;
  return [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C];
}

export function rotToVec(R: Mat3): Vec3 {
  const c = Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2));
  const th = Math.acos(c);
  if (th < 1e-9) return [0, 0, 0];
  const k = th / (2 * Math.sin(th));
  return [(R[7] - R[5]) * k, (R[2] - R[6]) * k, (R[3] - R[1]) * k];
}

/**
 * PnP iterativo (Levenberg-Marquardt) com intrínsecos fixos, a partir de uma pose inicial
 * (ex.: o alinhamento manual aproximado). ≥ 4 pontos.
 */
export function refinePnP(X: Vec3[], x: [number, number][], init: CameraPose, iterations = 30): CameraPose {
  if (X.length < 4) throw new Error('São precisos pelo menos 4 pontos.');
  let p = [...rotToVec(init.R), ...init.t];
  const poseOf = (q: number[]): CameraPose => ({ ...init, R: rodrigues([q[0], q[1], q[2]]), t: [q[3], q[4], q[5]], rms: 0 });
  const resid = (q: number[]) => {
    const pose = poseOf(q);
    const r: number[] = [];
    for (let i = 0; i < X.length; i++) {
      const u = project(pose, X[i]);
      r.push(u[0] - x[i][0], u[1] - x[i][1]);
    }
    return r;
  };
  let lambda = 1e-3;
  let r = resid(p);
  let cost = r.reduce((s, v) => s + v * v, 0);
  for (let it = 0; it < iterations; it++) {
    const J: number[][] = [];
    for (let k = 0; k < 6; k++) {
      const h = k < 3 ? 1e-6 : 1e-4;
      const q = p.slice();
      q[k] += h;
      const rk = resid(q);
      J.push(rk.map((v, i) => (v - r[i]) / h));
    }
    const JtJ = J.map((a) => J.map((b) => a.reduce((s, v, i) => s + v * b[i], 0)));
    const Jtr = J.map((a) => a.reduce((s, v, i) => s + v * r[i], 0));
    let improved = false;
    for (let tries = 0; tries < 10 && !improved; tries++) {
      const A = JtJ.map((row, i) => row.map((v, j) => v + (i === j ? lambda * (JtJ[i][i] || 1) : 0)));
      const dp = solve(A, Jtr.map((v) => -v));
      if (!dp) {
        lambda *= 10;
        continue;
      }
      const q = p.map((v, i) => v + dp[i]);
      const rq = resid(q);
      const cq = rq.reduce((s, v) => s + v * v, 0);
      if (cq < cost) {
        p = q;
        r = rq;
        cost = cq;
        lambda = Math.max(lambda / 10, 1e-9);
        improved = true;
      } else lambda *= 10;
    }
    if (!improved) break;
  }
  const pose = poseOf(p);
  pose.rms = Math.sqrt(cost / X.length);
  return pose;
}

function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-14) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / M[i][i]);
}

/** Pose da câmara: DLT com ≥ 6 pontos (refinado por LM); senão LM a partir da pose dada. */
export function solveCamera(X: Vec3[], x: [number, number][], init: CameraPose): CameraPose {
  if (X.length >= 6) {
    try {
      const d = cameraDLT(X, x);
      if (d.t[2] > 0 && Number.isFinite(d.rms) && d.fx > 0 && d.fy > 0) {
        const ref = refinePnP(X, x, d);
        return ref.rms <= d.rms ? ref : d;
      }
    } catch {
      /* cai para o PnP */
    }
  }
  return refinePnP(X, x, init);
}
