/**
 * Implantes dentários (na mandíbula nativa ou na reconstrução com fíbula/crista ilíaca):
 * posição e eixo, verificação de osso à volta, distância a estruturas críticas e dose de
 * radioterapia, e guia de perfuração com mangas (impressão 3D).
 */
import { LABEL_BONE, LABEL_RECON } from './labels';
import { boneDistanceSampler, fineGrid, gridMesh } from './mandible';
import { segmentMesh, mergeMeshes } from './fibula';
import type { EditContext, SurfacePoint } from './edits';
import type { MeshData } from './surfaceNets';
import type { Vec3 } from './volume';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => scale(a, 1 / (len(a) || 1));

export interface Implant {
  /** plataforma (entrada no osso) */
  p: Vec3;
  /** eixo unitário, da plataforma para o ápex */
  axis: Vec3;
  diameter: number;
  length: number;
}

export const apex = (im: Implant): Vec3 => add(im.p, scale(im.axis, im.length));

/** Base ortonormal perpendicular a um eixo. */
function basis(a: Vec3): [Vec3, Vec3] {
  const h: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = norm(cross(a, h));
  return [u, cross(a, u)];
}

/**
 * Eixo inicial: perpendicular à crista óssea (contrário à normal da superfície), puxado para o eixo
 * protético vertical (para baixo na mandíbula, para cima no maxilar).
 */
export function defaultAxis(hit: SurfacePoint, prosthetic = 0.5): Vec3 {
  const into = scale(hit.n, -1);
  const vertical: Vec3 = into[2] <= 0 ? [0, 0, -1] : [0, 0, 1];
  return norm(add(scale(into, 1 - prosthetic), scale(vertical, prosthetic)));
}

/** Inclina o eixo (graus) — vestíbulo-lingual (à volta de u) e mesio-distal (à volta de v). */
export function tiltAxis(axis: Vec3, bucco: number, mesio: number): Vec3 {
  const [u, v] = basis(axis);
  const a = (bucco * Math.PI) / 180, b = (mesio * Math.PI) / 180;
  return norm(add(add(scale(axis, Math.cos(a) * Math.cos(b)), scale(v, Math.sin(a))), scale(u, Math.sin(b))));
}

export function implantMesh(im: Implant): MeshData {
  const r = im.diameter / 2;
  const A = im.p, B = apex(im);
  const body = segmentMesh(A, add(B, scale(im.axis, -r * 0.6)), im.axis, im.axis, r, 24);
  // ápex arredondado (cone curto)
  const tip = segmentMesh(add(B, scale(im.axis, -r * 0.6)), B, im.axis, im.axis, r * 0.55, 24);
  // pilar protético (prolongamento acima da plataforma, para ver o eixo)
  const abut = segmentMesh(add(A, scale(im.axis, -6)), A, im.axis, im.axis, r * 0.45, 16);
  return mergeMeshes([body, tip, abut]);
}

export interface ImplantCheck {
  /** % do volume do implante dentro do osso */
  boneFraction: number;
  /** menor espessura de osso à volta (mm) — recomendado ≥ 1,5 mm */
  minWallMm: number;
  /** estrutura crítica mais próxima */
  critical: { name: string; mm: number } | null;
  /** menor distância a outro implante (superfície a superfície, mm) — recomendado ≥ 3 mm */
  nearestImplantMm: number;
  /** dose máxima de radioterapia ao longo do implante (Gy), se importada */
  doseMax: number | null;
  status: 'ok' | 'warn' | 'bad';
  notes: string[];
}

const isBone = (l: number) => l === LABEL_BONE || l === LABEL_RECON;

function labelAtP(ctx: EditContext, p: Vec3): number {
  const i = Math.round((p[0] - ctx.origin[0]) / ctx.spacing[0]), j = Math.round((p[1] - ctx.origin[1]) / ctx.spacing[1]), k = Math.round((p[2] - ctx.origin[2]) / ctx.spacing[2]);
  if (i < 0 || j < 0 || k < 0 || i >= ctx.dims[0] || j >= ctx.dims[1] || k >= ctx.dims[2]) return 0;
  return ctx.labels[i + ctx.dims[0] * (j + ctx.dims[1] * k)];
}

/** distância ponto–segmento */
function distToSegment(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  return len(sub(p, add(a, scale(ab, t))));
}

/** distância entre dois segmentos (amostragem fina, suficiente para implantes) */
function segSegDist(a0: Vec3, a1: Vec3, b0: Vec3, b1: Vec3): number {
  let m = Infinity;
  for (let s = 0; s <= 20; s++) {
    const p = add(a0, scale(sub(a1, a0), s / 20));
    m = Math.min(m, distToSegment(p, b0, b1));
  }
  return m;
}

export interface CheckDeps {
  /** estruturas nomeadas (ids por voxel) e quais são críticas */
  structs?: Uint8Array | null;
  critical?: Map<number, string>;
  /** dose (Gy) num ponto, se houver RTDOSE */
  doseAt?: (p: Vec3) => number | null;
}

export function checkImplant(ctx: EditContext, im: Implant, others: Implant[], deps: CheckDeps = {}): ImplantCheck {
  const r = im.diameter / 2;
  const [u, v] = basis(im.axis);
  const notes: string[] = [];
  const stepR = Math.min(0.5, ctx.spacing[0] / 2);
  /**
   * Ao longo de um raio: distância até ao fim da primeira camada de osso (cortical), atravessando a
   * medular (gordurosa na fíbula) — é a espessura de osso entre o implante e os tecidos moles.
   */
  const boneRun = (from: Vec3, dir: Vec3, max = 12): number => {
    let w = 0, seen = false, end = 0;
    while (w < max) {
      w += stepR;
      const b = isBone(labelAtP(ctx, add(from, scale(dir, w))));
      if (b) {
        seen = true;
        end = w;
      } else if (seen) break;
      else if (w > 7) break; // sem osso perto: perfuração
    }
    return seen ? end : 0;
  };
  /** dentro do invólucro ósseo (osso ou medular rodeada de osso) */
  const insideBone = (p: Vec3) => isBone(labelAtP(ctx, p)) || [u, v, scale(u, -1), scale(v, -1)].every((d) => boneRun(p, d, 10) > 0);
  // 1) fração dentro do osso (amostragem do cilindro)
  let inBone = 0, total = 0;
  for (let s = 0.5; s <= im.length; s += 0.5)
    for (let rr = 0; rr <= r; rr += r / 2)
      for (let a = 0; a < (rr ? 12 : 1); a++) {
        const ang = (a / 12) * 2 * Math.PI;
        const p = add(add(im.p, scale(im.axis, s)), add(scale(u, rr * Math.cos(ang)), scale(v, rr * Math.sin(ang))));
        total++;
        if (insideBone(p)) inBone++;
      }
  const boneFraction = total ? (100 * inBone) / total : 0;
  // 2) espessura de osso à volta: raios a partir da superfície do implante (a partir de 1,5 mm da plataforma)
  let minWall = Infinity;
  for (let s = 1.5; s <= im.length - 0.5; s += 1)
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * 2 * Math.PI;
      const dir = add(scale(u, Math.cos(ang)), scale(v, Math.sin(ang)));
      const base = add(add(im.p, scale(im.axis, s)), scale(dir, r));
      minWall = Math.min(minWall, boneRun(base, dir));
    }
  // ápex: osso para lá da ponta
  if (boneRun(apex(im), im.axis) < 1) notes.push('ápex perto da cortical / fora do osso');
  if (!Number.isFinite(minWall)) minWall = 0;
  // 3) estruturas críticas
  let critical: ImplantCheck['critical'] = null;
  if (deps.structs && deps.critical && deps.critical.size) {
    const R = im.length + 12;
    const c = add(im.p, scale(im.axis, im.length / 2));
    const [nx, ny, nz] = ctx.dims, sp = ctx.spacing, o = ctx.origin;
    const i0 = Math.max(0, Math.floor((c[0] - R - o[0]) / sp[0])), i1 = Math.min(nx - 1, Math.ceil((c[0] + R - o[0]) / sp[0]));
    const j0 = Math.max(0, Math.floor((c[1] - R - o[1]) / sp[1])), j1 = Math.min(ny - 1, Math.ceil((c[1] + R - o[1]) / sp[1]));
    const k0 = Math.max(0, Math.floor((c[2] - R - o[2]) / sp[2])), k1 = Math.min(nz - 1, Math.ceil((c[2] + R - o[2]) / sp[2]));
    const B = apex(im);
    for (let k = k0; k <= k1; k++)
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const id = deps.structs[i + nx * (j + ny * k)];
          if (!id) continue;
          const name = deps.critical.get(id);
          if (!name) continue;
          const d = distToSegment([o[0] + i * sp[0], o[1] + j * sp[1], o[2] + k * sp[2]], im.p, B) - r;
          if (!critical || d < critical.mm) critical = { name, mm: Math.max(0, d) };
        }
  }
  // 4) outros implantes
  let nearest = Infinity;
  for (const q of others) {
    if (q === im) continue;
    nearest = Math.min(nearest, segSegDist(im.p, apex(im), q.p, apex(q)) - r - q.diameter / 2);
  }
  // 5) dose
  let doseMax: number | null = null;
  if (deps.doseAt) {
    for (let s = 0; s <= im.length; s += 1) {
      const d = deps.doseAt(add(im.p, scale(im.axis, s)));
      if (d !== null && Number.isFinite(d)) doseMax = Math.max(doseMax ?? 0, d);
    }
  }
  let status: ImplantCheck['status'] = 'ok';
  if (boneFraction < 97 || minWall < 1.5 || (critical && critical.mm < 2) || nearest < 3 || (doseMax !== null && doseMax >= 50)) status = 'warn';
  if (boneFraction < 85 || (critical && critical.mm < 1) || nearest < 1.5) status = 'bad';
  if (boneFraction < 97) notes.push(`${Math.round(100 - boneFraction)} % do implante fora do osso`);
  if (minWall < 1.5) notes.push(`parede óssea ${minWall.toFixed(1).replace('.', ',')} mm (< 1,5)`);
  if (critical && critical.mm < 2) notes.push(`${critical.name} a ${critical.mm.toFixed(1).replace('.', ',')} mm`);
  if (nearest < 3) notes.push(`a ${Math.max(0, nearest).toFixed(1).replace('.', ',')} mm de outro implante (< 3)`);
  if (doseMax !== null && doseMax >= 50) notes.push(`osso com ${doseMax.toFixed(0)} Gy — risco de osteorradionecrose`);
  return { boneFraction, minWallMm: minWall, critical, nearestImplantMm: nearest, doseMax, status, notes };
}

export interface DrillGuideOptions {
  thickness?: number;
  clearance?: number;
  /** raio da zona de apoio à volta de cada implante (mm) */
  support?: number;
  /** manga: raio externo, raio do orifício (manga metálica de 5 mm) e altura (mm) */
  sleeveOuter?: number;
  sleeveInner?: number;
  sleeveHeight?: number;
  h?: number;
}

/**
 * Guia de perfuração: concha que copia a crista óssea (negativo, com folga) à volta dos implantes,
 * unida entre implantes vizinhos, com uma manga cilíndrica alinhada com cada eixo.
 */
export function drillGuideMesh(ctx: EditContext, bone: Uint8Array, implants: Implant[], o: DrillGuideOptions = {}): MeshData {
  if (!implants.length) throw new Error('Sem implantes.');
  const t = o.thickness ?? 2.5, cl = o.clearance ?? 0.2, R = o.support ?? 8, so = o.sleeveOuter ?? 4, si = o.sleeveInner ?? 2.55, sh = o.sleeveHeight ?? 5, h = o.h ?? 0.4;
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const im of implants)
    for (const q of [add(im.p, scale(im.axis, -(sh + t + 2))), im.p])
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], q[a] - R - 4);
        hi[a] = Math.max(hi[a], q[a] + R + 4);
      }
  const dist = boneDistanceSampler(ctx, bone, lo, hi, 10);
  const g = fineGrid(lo, hi, h);
  // eixo médio (direção "para dentro do osso")
  const mean = norm(implants.reduce((a, im) => add(a, im.axis), [0, 0, 0] as Vec3));
  // pontes entre implantes consecutivos (ordenados ao longo da arcada pela 1.ª componente principal)
  const ordered = implants.slice().sort((a, b) => a.p[0] - b.p[0]);
  const bridges: [Vec3, Vec3][] = [];
  for (let i = 1; i < ordered.length; i++) if (len(sub(ordered[i].p, ordered[i - 1].p)) < 45) bridges.push([ordered[i - 1].p, ordered[i].p]);
  const [gx, gy, gz] = g.dims;
  let q = 0;
  for (let k = 0; k < gz; k++)
    for (let j = 0; j < gy; j++)
      for (let i = 0; i < gx; i++, q++) {
        const p: Vec3 = [lo[0] + i * h, lo[1] + j * h, lo[2] + k * h];
        let inSleeve = false, inHole = false, near = false;
        for (const im of implants) {
          const d = sub(p, im.p);
          const along = dot(d, im.axis);
          const radial = len(sub(d, scale(im.axis, along)));
          if (along <= -cl && along >= -(sh + t) && radial <= so) inSleeve = true;
          if (along >= -1 - t && along <= 4 && radial <= R) near = true;
          // o orifício atravessa tudo (incluindo a concha)
          if (along <= 6 && along >= -(sh + t + 2) && radial <= si) inHole = true;
        }
        if (inHole) continue;
        if (!near)
          for (const [a, b] of bridges) {
            if (distToSegment(p, a, b) <= 4.5 && dot(sub(p, a), mean) <= 4) near = true;
          }
        const bd = inSleeve || near ? dist(p) : 99;
        // a manga não entra no osso
        let solid = inSleeve && bd >= cl;
        if (!solid && near) {
          // só a face oclusal/crestal (sem retenções que impeçam a colocação)
          if (bd >= cl && bd <= cl + t) solid = true;
        }
        if (solid) g.f[q] = 1;
      }
  return gridMesh(g, 0.6, 3);
}

/** Texto de resumo de um implante. */
export function implantLabel(i: number, im: Implant): string {
  return `Implante ${i + 1} · Ø ${im.diameter.toFixed(1)} × ${im.length.toFixed(1)} mm`;
}
