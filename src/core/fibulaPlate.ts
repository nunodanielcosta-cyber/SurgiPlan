/**
 * Placa de reconstrução + implantes na fíbula:
 *  - colisão entre cada parafuso da placa e os implantes (distância entre eixos menos os raios);
 *    propõe parafuso monocortical mais curto ou deixar o furo vazio, e verifica que cada segmento
 *    de fíbula fica com ≥ 2 parafusos;
 *  - posição de cada implante na fíbula dadora (ao longo do guia e ângulo à volta do eixo), para
 *    um guia único com as osteotomias e as perfurações dos implantes.
 */
import type { FibulaPlan } from './fibula';
import type { Vec3 } from './volume';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => scale(a, 1 / (len(a) || 1));
const r1 = (x: number) => Math.round(x * 10) / 10;

/** Distância mínima entre os segmentos [p0,p1] e [q0,q1]. */
export function segSegDist(p0: Vec3, p1: Vec3, q0: Vec3, q1: Vec3): number {
  const d1 = sub(p1, p0), d2 = sub(q1, q0), r = sub(p0, q0);
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  let s: number, t: number;
  if (a <= 1e-9 && e <= 1e-9) return len(r);
  if (a <= 1e-9) {
    s = 0;
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = dot(d1, r);
    if (e <= 1e-9) {
      t = 0;
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = dot(d1, d2), den = a * e - b * b;
      s = den > 1e-9 ? Math.max(0, Math.min(1, (b * f - c * e) / den)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }
  return len(sub(add(p0, scale(d1, s)), add(q0, scale(d2, t))));
}

export interface ImplantLike { p: Vec3; axis: Vec3; diameter: number; length: number }

export interface ScrewCheck {
  index: number;
  p: Vec3;
  dir: Vec3;
  /** segmento de fíbula (ou -1 = coto mandibular) */
  segment: number;
  implant: number | null;
  /** folga ao implante mais próximo (mm; < 0 = interseção) */
  gapMm: number | null;
  status: 'ok' | 'encurtar' | 'deixar vazio';
  /** comprimento proposto (mm) */
  lengthMm: number;
}

export interface PlateImplantReport {
  screws: ScrewCheck[];
  conflicts: number;
  perSegment: { segment: number; usable: number }[];
  advice: string[];
}

/**
 * @param holes centros dos furos (sobre a placa) e direção para dentro do osso
 * @param joints junções da fíbula (para atribuir cada parafuso a um segmento)
 */
export function plateImplantCheck(
  holes: Vec3[], dirs: Vec3[], implants: ImplantLike[], joints: Vec3[], radiusMm: number,
  o: { screwLength?: number; screwDiameter?: number; clearance?: number; plateThickness?: number } = {},
): PlateImplantReport {
  const SL = o.screwLength ?? 2 * radiusMm + 1, sd = o.screwDiameter ?? 2.0, cl = o.clearance ?? 1.0, t = o.plateThickness ?? 2.4;
  const segOf = (p: Vec3) => {
    let best = -1, bd = radiusMm + 4;
    for (let s = 0; s + 1 < joints.length; s++) {
      const a = joints[s], b = joints[s + 1];
      const d = segSegDist(p, p, a, b);
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  };
  const screws: ScrewCheck[] = holes.map((h, k) => {
    const dir = norm(dirs[k]);
    const start = add(h, scale(dir, t / 2)); // face óssea da placa
    const gapFor = (L: number) => {
      let g = Infinity, who: number | null = null;
      implants.forEach((im, q) => {
        const d = segSegDist(start, add(start, scale(dir, L)), im.p, add(im.p, scale(norm(im.axis), im.length))) - sd / 2 - im.diameter / 2;
        if (d < g) { g = d; who = q; }
      });
      return { g, who };
    };
    const full = gapFor(SL);
    const segment = segOf(add(start, scale(dir, radiusMm)));
    if (!implants.length || full.g >= cl) return { index: k, p: h, dir, segment, implant: full.who, gapMm: implants.length ? r1(full.g) : null, status: 'ok', lengthMm: Math.round(SL) };
    // parafuso monocortical mais curto que ainda prenda (≥ 5 mm)
    for (let L = Math.floor(SL) - 1; L >= 5; L--) if (gapFor(L).g >= cl) return { index: k, p: h, dir, segment, implant: full.who, gapMm: r1(full.g), status: 'encurtar', lengthMm: L };
    return { index: k, p: h, dir, segment, implant: full.who, gapMm: r1(full.g), status: 'deixar vazio', lengthMm: 0 };
  });
  const nSeg = Math.max(0, joints.length - 1);
  const perSegment = Array.from({ length: nSeg }, (_, s) => ({ segment: s, usable: screws.filter((x) => x.segment === s && x.status !== 'deixar vazio').length }));
  const conflicts = screws.filter((s) => s.status !== 'ok').length;
  const advice: string[] = [];
  if (!implants.length) advice.push('Sem implantes planeados: coloque os implantes na fíbula para verificar colisões.');
  else if (!conflicts) advice.push(`Nenhum parafuso colide com os implantes (folga ≥ ${cl} mm).`);
  for (const s of screws.filter((x) => x.status !== 'ok'))
    advice.push(`Furo ${s.index + 1}${s.segment >= 0 ? ` (segmento ${s.segment + 1})` : ''}: ${s.gapMm! < 0 ? 'interseta o' : `a ${String(s.gapMm).replace('.', ',')} mm do`} implante ${s.implant! + 1} — ${s.status === 'encurtar' ? `parafuso monocortical de ${s.lengthMm} mm` : 'deixar o furo vazio'}.`);
  for (const ps of perSegment) if (ps.usable < 2) advice.push(`Segmento ${ps.segment + 1}: só ${ps.usable} parafuso(s) utilizável(is) — afaste um implante ou desloque a placa (mín. 2 por segmento).`);
  if (implants.length) advice.push('Posicione a placa abaixo dos implantes (bordo inferior da fíbula) e os parafusos entre implantes; implantes a ≥ 7 mm das osteotomias.');
  return { screws, conflicts, perSegment, advice };
}

/**
 * Posição de um ponto da fíbula final na fíbula dadora (referencial do guia: eixo +x, ψ = 0 na face
 * do guia, +y). Usa a direção de flexão de cada junção, que na fíbula reta corresponde ao ângulo da
 * cunha (wedgeRotations).
 */
export function toDonor(plan: FibulaPlan, p: Vec3, lead = 10): { segment: number; x: number; psiDeg: number; rMm: number } {
  const J = plan.joints;
  let seg = 0, bd = Infinity;
  for (let s = 0; s + 1 < J.length; s++) {
    const d = segSegDist(p, p, J[s], J[s + 1]);
    if (d < bd) { bd = d; seg = s; }
  }
  const a = norm(sub(J[seg + 1], J[seg]));
  const nJ = plan.bendDirs.length;
  const j = nJ ? Math.min(seg, nJ - 1) : -1;
  let ref: Vec3, psiRef: number;
  if (j >= 0) {
    const b = plan.bendDirs[j];
    ref = norm(sub(b, scale(a, dot(b, a))));
    psiRef = plan.wedgeRotations[j] ?? 0;
  } else {
    // um só segmento: rotação livre — a face superior (crista) fica para o guia
    const up: Vec3 = [0, 0, 1];
    ref = norm(sub(up, scale(a, dot(up, a))));
    psiRef = 0;
  }
  const v = sub(p, J[seg]);
  const tAlong = dot(v, a);
  const rad = sub(v, scale(a, tAlong));
  const phi = Math.atan2(dot(rad, cross(a, ref)), dot(rad, ref));
  const cum = plan.lengths.slice(0, seg).reduce((x, y) => x + y, 0);
  let psi = psiRef + (phi * 180) / Math.PI;
  psi = ((((psi + 180) % 360) + 360) % 360) - 180;
  return { segment: seg, x: r1(lead + cum + tAlong), psiDeg: Math.round(psi), rMm: r1(len(rad)) };
}

/** Perfurações dos implantes no guia dador (ponto de entrada no córtex = ponto do implante). */
export function donorDrills(plan: FibulaPlan, implants: ImplantLike[], lead = 10) {
  return implants.map((im, k) => ({ implant: k, ...toDonor(plan, im.p, lead) }));
}
