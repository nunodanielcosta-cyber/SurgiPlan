/**
 * Simetria facial: plano médio-sagital ajustado à anatomia (posição + inclinações) e molde em espelho
 * do lado saudável, para reconstrução da mandíbula, órbita, malar ou contorno facial.
 */
import { distanceTransform } from './lineOps';
import type { Dims, Vec3 } from './volume';

export interface MidPlane {
  /** normal unitária (≈ eixo x, esquerda–direita) */
  n: Vec3;
  /** n·p = d */
  d: number;
}

export interface MidPlaneFit {
  plane: MidPlane;
  /** distância média (mm) entre a superfície e o seu espelho — 0 = simetria perfeita */
  residualMm: number;
  /** o mesmo com o plano inicial (centro de massa, sem inclinação) */
  startResidualMm: number;
  yawDeg: number;
  rollDeg: number;
  /** x (mm) do plano à altura do centro da anatomia */
  midX: number;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function reflect(pl: MidPlane, p: Vec3): Vec3 {
  const s = 2 * (dot(pl.n, p) - pl.d);
  return [p[0] - s * pl.n[0], p[1] - s * pl.n[1], p[2] - s * pl.n[2]];
}

/** Lado do plano: +1 (esquerda do doente, x maior em LPS) ou −1. */
export const sideOf = (pl: MidPlane, p: Vec3) => Math.sign(dot(pl.n, p) - pl.d) || 1;

function planeFrom(yaw: number, roll: number, pivot: Vec3, offset: number): MidPlane {
  const n: Vec3 = [Math.cos(yaw) * Math.cos(roll), Math.sin(yaw), Math.sin(roll)];
  const l = Math.hypot(n[0], n[1], n[2]);
  const nn: Vec3 = [n[0] / l, n[1] / l, n[2] / l];
  return { n: nn, d: dot(nn, pivot) + offset };
}

/**
 * Ajusta o plano médio-sagital a uma máscara (ex.: osso do crânio e face): minimiza a distância entre
 * a superfície e o seu espelho. Trabalha numa grelha reduzida (≤ ~3 M voxels).
 */
export function fitMidPlane(mask: Uint8Array, dims: Dims, spacing: Vec3, origin: Vec3, initX?: number): MidPlaneFit {
  const [nx, ny, nz] = dims;
  // fator de redução
  let f = 1;
  while ((nx / f) * (ny / f) * (nz / f) > 3e6) f++;
  const dd: Dims = [Math.ceil(nx / f), Math.ceil(ny / f), Math.ceil(nz / f)];
  const ds: Vec3 = [spacing[0] * f, spacing[1] * f, spacing[2] * f];
  const small = new Uint8Array(dd[0] * dd[1] * dd[2]);
  let sx = 0, sy = 0, sz = 0, cnt = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++) {
      const row = nx * (j + ny * k);
      for (let i = 0; i < nx; i++)
        if (mask[row + i]) {
          small[Math.floor(i / f) + dd[0] * (Math.floor(j / f) + dd[1] * Math.floor(k / f))] = 1;
          sx += i;
          sy += j;
          sz += k;
          cnt++;
        }
    }
  if (cnt < 50) throw new Error('Pouca anatomia para estimar o plano médio.');
  const centroid: Vec3 = [origin[0] + (sx / cnt) * spacing[0], origin[1] + (sy / cnt) * spacing[1], origin[2] + (sz / cnt) * spacing[2]];
  // superfície (voxels com um vizinho vazio)
  const surf = new Uint8Array(small.length);
  const pts: Vec3[] = [];
  const [ax, ay, az] = dd;
  for (let k = 1; k < az - 1; k++)
    for (let j = 1; j < ay - 1; j++)
      for (let i = 1; i < ax - 1; i++) {
        const id = i + ax * (j + ay * k);
        if (!small[id]) continue;
        if (small[id - 1] && small[id + 1] && small[id - ax] && small[id + ax] && small[id - ax * ay] && small[id + ax * ay]) continue;
        surf[id] = 1;
        pts.push([origin[0] + (i + 0.5) * ds[0] - spacing[0] / 2, origin[1] + (j + 0.5) * ds[1] - spacing[1] / 2, origin[2] + (k + 0.5) * ds[2] - spacing[2] / 2]);
      }
  const dist = distanceTransform(surf, dd, ds, 30);
  // subamostra de pontos (determinística)
  const step = Math.max(1, Math.floor(pts.length / 6000));
  const P = pts.filter((_, i) => i % step === 0);
  const sOrigin: Vec3 = [origin[0] + (ds[0] - spacing[0]) / 2, origin[1] + (ds[1] - spacing[1]) / 2, origin[2] + (ds[2] - spacing[2]) / 2];
  const cost = (pl: MidPlane) => {
    let s = 0;
    for (const p of P) {
      const q = reflect(pl, p);
      const i = Math.round((q[0] - sOrigin[0]) / ds[0]), j = Math.round((q[1] - sOrigin[1]) / ds[1]), k = Math.round((q[2] - sOrigin[2]) / ds[2]);
      const v = i < 0 || j < 0 || k < 0 || i >= ax || j >= ay || k >= az ? 12 : Math.min(12, dist[i + ax * (j + ay * k)]);
      s += v;
    }
    return s / P.length;
  };
  const pivot: Vec3 = [initX ?? centroid[0], centroid[1], centroid[2]];
  let x = [0, 0, 0]; // offset (mm), yaw, roll (rad)
  const evalX = (v: number[]) => cost(planeFrom(v[1], v[2], pivot, v[0]));
  const start = evalX(x);
  let best = start;
  // procura grosseira no deslocamento (o centro de massa pode estar desviado por assimetria / tumor)
  for (let o = -12; o <= 12; o += 2) {
    const c = evalX([o, 0, 0]);
    if (c < best) {
      best = c;
      x = [o, 0, 0];
    }
  }
  let steps = [2, (4 * Math.PI) / 180, (4 * Math.PI) / 180];
  for (let it = 0; it < 60 && steps[0] > 0.05; it++) {
    let improved = false;
    for (let a = 0; a < 3; a++)
      for (const sgn of [1, -1]) {
        const y = x.slice();
        y[a] += sgn * steps[a];
        if (a > 0 && Math.abs(y[a]) > (15 * Math.PI) / 180) continue;
        const c = evalX(y);
        if (c < best - 1e-4) {
          best = c;
          x = y;
          improved = true;
        }
      }
    if (!improved) steps = steps.map((s) => s / 2);
  }
  const plane = planeFrom(x[1], x[2], pivot, x[0]);
  return {
    plane,
    residualMm: best,
    startResidualMm: start,
    midX: (plane.d - plane.n[1] * pivot[1] - plane.n[2] * pivot[2]) / plane.n[0],
    yawDeg: (x[1] * 180) / Math.PI,
    rollDeg: (x[2] * 180) / Math.PI,
  };
}

export interface MirrorResult {
  /** voxels do molde (espelho do lado saudável dentro da região) */
  template: Int32Array;
  /** voxels do molde que faltam no lado do defeito (osso/tecido a reconstruir) */
  missing: Int32Array;
  templateCm3: number;
  missingCm3: number;
  /** % do molde já presente no lado do defeito (100 % = sem defeito) */
  overlapPct: number;
}

/**
 * Molde em espelho: dentro de uma esfera à volta de `center` (no lado do defeito), cada voxel recebe a
 * anatomia do ponto simétrico (lado saudável).
 */
export function mirrorTemplate(source: Uint8Array, current: Uint8Array, dims: Dims, spacing: Vec3, origin: Vec3, plane: MidPlane, center: Vec3, radiusMm: number): MirrorResult {
  const [nx, ny, nz] = dims;
  const side = sideOf(plane, center);
  const tpl: number[] = [], miss: number[] = [];
  let both = 0;
  const r2 = radiusMm * radiusMm;
  const i0 = Math.max(0, Math.floor((center[0] - radiusMm - origin[0]) / spacing[0])), i1 = Math.min(nx - 1, Math.ceil((center[0] + radiusMm - origin[0]) / spacing[0]));
  const j0 = Math.max(0, Math.floor((center[1] - radiusMm - origin[1]) / spacing[1])), j1 = Math.min(ny - 1, Math.ceil((center[1] + radiusMm - origin[1]) / spacing[1]));
  const k0 = Math.max(0, Math.floor((center[2] - radiusMm - origin[2]) / spacing[2])), k1 = Math.min(nz - 1, Math.ceil((center[2] + radiusMm - origin[2]) / spacing[2]));
  for (let k = k0; k <= k1; k++)
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const p: Vec3 = [origin[0] + i * spacing[0], origin[1] + j * spacing[1], origin[2] + k * spacing[2]];
        if ((p[0] - center[0]) ** 2 + (p[1] - center[1]) ** 2 + (p[2] - center[2]) ** 2 > r2) continue;
        if (sideOf(plane, p) !== side) continue; // só o lado do defeito
        const q = reflect(plane, p);
        const a = Math.round((q[0] - origin[0]) / spacing[0]), b = Math.round((q[1] - origin[1]) / spacing[1]), c = Math.round((q[2] - origin[2]) / spacing[2]);
        if (a < 0 || b < 0 || c < 0 || a >= nx || b >= ny || c >= nz) continue;
        if (!source[a + nx * (b + ny * c)]) continue;
        const id = i + nx * (j + ny * k);
        tpl.push(id);
        if (current[id]) both++;
        else miss.push(id);
      }
  const vox = (spacing[0] * spacing[1] * spacing[2]) / 1000;
  return {
    template: Int32Array.from(tpl),
    missing: Int32Array.from(miss),
    templateCm3: tpl.length * vox,
    missingCm3: miss.length * vox,
    overlapPct: tpl.length ? (100 * both) / tpl.length : 0,
  };
}
