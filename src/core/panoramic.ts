/**
 * Reformatação panorâmica da mandíbula (tipo ortopantomografia): a imagem segue a arcada, com a
 * espessura do corte escolhida, e cada píxel sabe a que ponto 3D corresponde.
 */
import { sampleTrilinear } from './fusion';
import type { Dims, Vec3, Volume } from './volume';

export interface ArchCurve {
  /** pontos da arcada (z ignorado na reformatação), da direita do doente para a esquerda */
  pts: Vec3[];
  zMin: number;
  zMax: number;
}

/**
 * Arcada a partir da máscara da mandíbula: em setores angulares à volta do centro da arcada, a
 * distância mediana do osso. Funciona com a mandíbula da IA, de uma estrutura ou do fantoma.
 */
export function archFromMask(mask: Uint8Array, dims: Dims, spacing: Vec3, origin: Vec3): ArchCurve | null {
  const [nx, ny, nz] = dims;
  let sx = 0, sy = 0, n = 0, zlo = Infinity, zhi = -Infinity;
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  const stride = Math.max(1, Math.round(1.5 / spacing[0]));
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j += stride)
      for (let i = 0; i < nx; i += stride) {
        if (!mask[i + nx * (j + ny * k)]) continue;
        const x = origin[0] + i * spacing[0], y = origin[1] + j * spacing[1], z = origin[2] + k * spacing[2];
        xs.push(x);
        ys.push(y);
        zs.push(z);
        sx += x;
        sy += y;
        n++;
        zlo = Math.min(zlo, z);
        zhi = Math.max(zhi, z);
      }
  if (n < 100) return null;
  // o centro da arcada fica atrás do centro de massa (a mandíbula abre para trás: +y em LPS)
  const cx = sx / n;
  let ymin = Infinity, ymax = -Infinity;
  for (const y of ys) {
    ymin = Math.min(ymin, y);
    ymax = Math.max(ymax, y);
  }
  const cy = ymin + 0.62 * (ymax - ymin);
  // setores de −115° (direita do doente) a +115° (esquerda); 0° = anterior (−y)
  const bins = new Map<number, { r: number[]; z: number[] }>();
  const W = 5;
  for (let q = 0; q < xs.length; q++) {
    const dx = xs[q] - cx, dy = ys[q] - cy;
    const ang = (Math.atan2(dx, -dy) * 180) / Math.PI;
    if (Math.abs(ang) > 115) continue;
    const b = Math.round(ang / W);
    let e = bins.get(b);
    if (!e) bins.set(b, (e = { r: [], z: [] }));
    e.r.push(Math.hypot(dx, dy));
    e.z.push(zs[q]);
  }
  const med = (a: number[]) => {
    const s = a.slice().sort((x, y) => x - y);
    return s[Math.floor(s.length / 2)];
  };
  const pts: Vec3[] = [];
  for (const b of [...bins.keys()].sort((a, c) => a - c)) {
    const e = bins.get(b)!;
    if (e.r.length < 8) continue;
    const a = (b * W * Math.PI) / 180, r = med(e.r);
    pts.push([cx + r * Math.sin(a), cy - r * Math.cos(a), med(e.z)]);
  }
  if (pts.length < 4) return null;
  // direita do doente (x menor em LPS) primeiro
  if (pts[0][0] > pts[pts.length - 1][0]) pts.reverse();
  return { pts: smoothCurve(pts, 2), zMin: zlo - 8, zMax: zhi + 8 };
}

/** Arcada a partir de pontos marcados pelo utilizador. */
export function archFromPoints(points: Vec3[], spanMm = 70): ArchCurve | null {
  if (points.length < 3) return null;
  const pts = points.slice();
  if (pts[0][0] > pts[pts.length - 1][0]) pts.reverse();
  const zc = pts.reduce((a, p) => a + p[2], 0) / pts.length;
  return { pts, zMin: zc - spanMm / 2, zMax: zc + spanMm / 2 };
}

function smoothCurve(p: Vec3[], it: number): Vec3[] {
  let c = p;
  for (let t = 0; t < it; t++) c = c.map((q, i) => (i === 0 || i === c.length - 1 ? q : ([0, 1, 2].map((a) => (c[i - 1][a] + 2 * q[a] + c[i + 1][a]) / 4) as Vec3)));
  return c;
}

/** Reamostra a curva (no plano axial) com passo constante; devolve pontos e normais vestibulares. */
export function resampleArch(curve: Vec3[], step: number): { pts: [number, number][]; normals: [number, number][]; length: number } {
  const seg: number[] = [0];
  for (let i = 1; i < curve.length; i++) seg.push(seg[i - 1] + Math.hypot(curve[i][0] - curve[i - 1][0], curve[i][1] - curve[i - 1][1]));
  const L = seg[seg.length - 1];
  const n = Math.max(2, Math.floor(L / step) + 1);
  const pts: [number, number][] = [];
  let k = 0;
  for (let s = 0; s < n; s++) {
    const d = s * step;
    while (k < seg.length - 2 && seg[k + 1] < d) k++;
    const t = (d - seg[k]) / (seg[k + 1] - seg[k] || 1);
    pts.push([curve[k][0] + (curve[k + 1][0] - curve[k][0]) * t, curve[k][1] + (curve[k + 1][1] - curve[k][1]) * t]);
  }
  // centro de curvatura médio: normal para fora da arcada
  const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  const normals = pts.map((p, i) => {
    const a = pts[Math.max(0, i - 2)], b = pts[Math.min(pts.length - 1, i + 2)];
    let tx = b[0] - a[0], ty = b[1] - a[1];
    const l = Math.hypot(tx, ty) || 1;
    tx /= l;
    ty /= l;
    let nx = ty, ny = -tx;
    if (nx * (p[0] - cx) + ny * (p[1] - cy) < 0) {
      nx = -nx;
      ny = -ny;
    }
    return [nx, ny] as [number, number];
  });
  return { pts, normals, length: L };
}

export interface PanoOptions {
  /** espessura do corte (mm) */
  thickness: number;
  /** deslocamento vestibular (+) / lingual (−) do centro do corte (mm) */
  offset: number;
  /** tamanho do píxel (mm) */
  step: number;
  mode: 'mean' | 'mip';
}

export interface Panorama {
  width: number;
  height: number;
  /** valores (HU) por píxel, linha a linha de cima para baixo */
  data: Float32Array;
  /** etiqueta (estrutura) no centro do corte, por píxel */
  structs: Uint8Array;
  /** alterações do plano no centro do corte (1 = osso removido, 2 = reconstrução), por píxel */
  plan: Uint8Array;
  pts: [number, number][];
  normals: [number, number][];
  zMax: number;
  step: number;
  offset: number;
  lengthMm: number;
}

export function panoramic(vol: Volume, arch: ArchCurve, o: PanoOptions, structs?: Uint8Array | null, plan?: Uint8Array | null): Panorama {
  const { pts, normals, length } = resampleArch(arch.pts, o.step);
  const W = pts.length, H = Math.max(2, Math.round((arch.zMax - arch.zMin) / o.step));
  const data = new Float32Array(W * H), st = new Uint8Array(W * H), pl = new Uint8Array(W * H);
  const nT = Math.max(1, Math.round(o.thickness / Math.max(0.5, vol.spacing[0] * 0.75)));
  const [nx, ny, nz] = vol.dims;
  for (let u = 0; u < W; u++) {
    const [px, py] = pts[u], [qx, qy] = normals[u];
    for (let v = 0; v < H; v++) {
      const z = arch.zMax - v * o.step;
      let acc = 0, cnt = 0, mx = -Infinity;
      for (let t = 0; t < nT; t++) {
        const off = o.offset + (nT === 1 ? 0 : -o.thickness / 2 + (t * o.thickness) / (nT - 1));
        const val = sampleTrilinear(vol, [px + qx * off, py + qy * off, z]);
        if (!Number.isFinite(val)) continue;
        acc += val;
        cnt++;
        if (val > mx) mx = val;
      }
      const id = u + W * v;
      data[id] = cnt ? (o.mode === 'mip' ? mx : acc / cnt) : -1024;
      if (structs || plan) {
        const i = Math.round((px + qx * o.offset - vol.origin[0]) / vol.spacing[0]), j = Math.round((py + qy * o.offset - vol.origin[1]) / vol.spacing[1]), k = Math.round((z - vol.origin[2]) / vol.spacing[2]);
        if (i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz) {
          if (structs) st[id] = structs[i + nx * (j + ny * k)];
          if (plan) {
            // o plano é escasso na espessura do corte: basta um voxel alterado ao longo da normal
            let m = 0;
            for (let t = -o.thickness / 2; t <= o.thickness / 2 && m !== 2; t += vol.spacing[0]) {
              const a = Math.round((px + qx * (o.offset + t) - vol.origin[0]) / vol.spacing[0]), b = Math.round((py + qy * (o.offset + t) - vol.origin[1]) / vol.spacing[1]);
              if (a < 0 || b < 0 || a >= nx || b >= ny) continue;
              const v = plan[a + nx * (b + ny * k)];
              if (v > m) m = v;
            }
            pl[id] = m;
          }
        }
      }
    }
  }
  return { width: W, height: H, data, structs: st, plan: pl, pts, normals, zMax: arch.zMax, step: o.step, offset: o.offset, lengthMm: length };
}

/** Píxel da panorâmica → ponto 3D (LPS). */
export function panoToWorld(p: Panorama, u: number, v: number): Vec3 {
  const i = Math.max(0, Math.min(p.width - 1, Math.round(u)));
  return [p.pts[i][0] + p.normals[i][0] * p.offset, p.pts[i][1] + p.normals[i][1] * p.offset, p.zMax - v * p.step];
}

/** Ponto 3D → píxel da panorâmica (u ao longo da arcada, v em altura) e distância ao corte (mm). */
export function worldToPano(p: Panorama, q: Vec3): { u: number; v: number; dist: number } {
  let best = Infinity, bu = 0, bd = 0;
  for (let i = 0; i < p.width; i++) {
    const dx = q[0] - p.pts[i][0], dy = q[1] - p.pts[i][1];
    const along = dx * p.normals[i][0] + dy * p.normals[i][1];
    const d2 = dx * dx + dy * dy - along * along;
    if (d2 < best) {
      best = d2;
      bu = i;
      bd = along - p.offset;
    }
  }
  return { u: bu, v: (p.zMax - q[2]) / p.step, dist: bd };
}
