/**
 * Planeamento de reconstrução mandibular com retalho livre de fíbula.
 *  - curva de reconstrução (spline pelos pontos escolhidos)
 *  - cadeia de segmentos retos (osteotomias em cunha) que melhor segue a curva
 *  - ângulos de cunha e orientação de cada cunha à volta do eixo da fíbula
 *  - malhas dos segmentos na posição final e guia de corte para a fíbula (STL)
 */
import { strokeDistance, textStrokes } from './engrave';
import { surfaceNets, taubinSmooth, type MeshData } from './surfaceNets';
import { gaussianBlur3D, type Vec3 } from './volume';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => scale(a, 1 / (len(a) || 1));

/** Spline Catmull-Rom (centrípeta simplificada) amostrada a cada `step` mm. */
export function catmullRom(pts: Vec3[], step = 1): Vec3[] {
  if (pts.length < 2) return pts.slice();
  const P = [sub(scale(pts[0], 2), pts[1]), ...pts, sub(scale(pts[pts.length - 1], 2), pts[pts.length - 2])];
  const out: Vec3[] = [pts[0]];
  for (let i = 1; i < P.length - 2; i++) {
    const [p0, p1, p2, p3] = [P[i - 1], P[i], P[i + 1], P[i + 2]];
    const n = Math.max(1, Math.ceil(len(sub(p2, p1)) / step));
    for (let k = 1; k <= n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1]), f(p0[2], p1[2], p2[2], p3[2])]);
    }
  }
  return out;
}

function arcLengths(path: Vec3[]): number[] {
  const s = [0];
  for (let i = 1; i < path.length; i++) s.push(s[i - 1] + len(sub(path[i], path[i - 1])));
  return s;
}

function distPointSeg(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  return len(sub(p, add(a, scale(ab, t))));
}

export interface FibulaPlan {
  /** pontos de junção (N+1), na posição final */
  joints: Vec3[];
  lengths: number[];
  /** ângulo de flexão em cada junção interior (graus) = ângulo da cunha */
  wedgeAngles: number[];
  /** orientação de cada cunha à volta do eixo da fíbula (graus, 0 = primeira cunha) */
  wedgeRotations: number[];
  /** direção de flexão de cada junção (vetor unitário perpendicular ao segmento anterior) */
  bendDirs: Vec3[];
  maxDevMm: number;
  meanDevMm: number;
  totalLength: number;
  curve: Vec3[];
}

export interface PlanOptions {
  /** número de segmentos; 0 = automático */
  segments: number;
  minSegment: number;
  /** desvio máximo aceitável (mm) para o modo automático */
  maxDev: number;
  maxSegments?: number;
}

/** Cadeia de N segmentos com extremos na curva, otimizada por descida coordenada. */
function fitChain(curve: Vec3[], s: number[], n: number, minSeg: number) {
  const total = s[s.length - 1];
  const at = (x: number): Vec3 => {
    let i = 1;
    while (i < s.length - 1 && s[i] < x) i++;
    const f = (x - s[i - 1]) / ((s[i] - s[i - 1]) || 1);
    return add(curve[i - 1], scale(sub(curve[i], curve[i - 1]), Math.max(0, Math.min(1, f))));
  };
  const br = Array.from({ length: n + 1 }, (_, i) => (total * i) / n);
  const cost = (b: number[]) => {
    let c = 0, mx = 0;
    const J = b.map(at);
    let seg = 0;
    for (let i = 0; i < curve.length; i++) {
      while (seg < n - 1 && s[i] > b[seg + 1]) seg++;
      const d = distPointSeg(curve[i], J[seg], J[seg + 1]);
      c += d * d;
      mx = Math.max(mx, d);
    }
    for (let k = 0; k < n; k++) if (b[k + 1] - b[k] < minSeg) c += 1e6 * (minSeg - (b[k + 1] - b[k]));
    return { c, mx, mean: Math.sqrt(c / curve.length) };
  };
  let best = cost(br);
  for (let step = total / (2 * n); step > 0.2; step *= 0.6) {
    let improved = true;
    while (improved) {
      improved = false;
      for (let k = 1; k < n; k++)
        for (const dlt of [-step, step]) {
          const cand = br.slice();
          cand[k] = Math.max(cand[k - 1] + 1, Math.min(cand[k + 1] - 1, cand[k] + dlt));
          const c = cost(cand);
          if (c.c < best.c - 1e-9) {
            br.splice(0, br.length, ...cand);
            best = c;
            improved = true;
          }
        }
    }
  }
  return { joints: br.map(at), maxDev: best.mx, meanDev: best.mean, feasible: br.every((b, i) => i === 0 || b - br[i - 1] >= minSeg - 1e-6) };
}

export function planFibula(controlPts: Vec3[], o: PlanOptions): FibulaPlan {
  if (controlPts.length < 2) throw new Error('São necessários pelo menos 2 pontos.');
  const curve = catmullRom(controlPts, 1);
  const s = arcLengths(curve);
  const total = s[s.length - 1];
  const maxN = Math.max(1, Math.min(o.maxSegments ?? 4, Math.floor(total / o.minSegment)));
  let fit: ReturnType<typeof fitChain> | null = null;
  if (o.segments > 0) fit = fitChain(curve, s, Math.min(o.segments, maxN), o.minSegment);
  else {
    for (let n = 1; n <= maxN; n++) {
      fit = fitChain(curve, s, n, o.minSegment);
      if (fit.maxDev <= o.maxDev) break;
    }
  }
  const J = fit!.joints;
  const lengths = J.slice(1).map((p, i) => len(sub(p, J[i])));
  const dirs = J.slice(1).map((p, i) => norm(sub(p, J[i])));
  // ângulos e orientação das cunhas com transporte paralelo do referencial ao longo da cadeia
  const wedgeAngles: number[] = [];
  const wedgeRotations: number[] = [];
  const bendDirs: Vec3[] = [];
  let ref: Vec3 | null = null; // referencial "0°" transportado
  for (let i = 0; i + 1 < dirs.length; i++) {
    const a = dirs[i], b = dirs[i + 1];
    const ang = Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
    wedgeAngles.push((ang * 180) / Math.PI);
    const bend = norm(sub(b, scale(a, dot(b, a))));
    bendDirs.push(bend);
    if (!ref) ref = bend;
    const y = cross(a, ref);
    wedgeRotations.push((Math.atan2(dot(bend, y), dot(bend, ref)) * 180) / Math.PI);
    // transporta ref para o segmento seguinte (rotação mínima de a para b)
    const axis = cross(a, b);
    const sa = len(axis);
    if (sa > 1e-9) {
      const k = scale(axis, 1 / sa);
      const c = Math.cos(ang), sn = Math.sin(ang);
      ref = norm(add(add(scale(ref, c), scale(cross(k, ref), sn)), scale(k, dot(k, ref) * (1 - c))));
    }
  }
  return {
    joints: J,
    lengths,
    wedgeAngles,
    wedgeRotations,
    bendDirs,
    maxDevMm: fit!.maxDev,
    meanDevMm: fit!.meanDev,
    totalLength: lengths.reduce((a, b) => a + b, 0),
    curve,
  };
}

/**
 * Malha de um segmento de fíbula (cilindro de raio r) entre A e B, com as extremidades cortadas
 * nos planos de osteotomia (normais nA, nB; bissetrizes nas junções).
 */
export function segmentMesh(A: Vec3, B: Vec3, nA: Vec3, nB: Vec3, r: number, sides = 28): MeshData {
  const d = norm(sub(B, A));
  const h: Vec3 = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = norm(cross(d, h)), v = cross(d, u);
  const pos: number[] = [];
  const ring = (P: Vec3, n: Vec3) => {
    for (let k = 0; k < sides; k++) {
      const a = (2 * Math.PI * k) / sides;
      const c = add(scale(u, r * Math.cos(a)), scale(v, r * Math.sin(a)));
      const den = dot(d, n);
      const t = Math.abs(den) > 1e-6 ? -dot(c, n) / den : 0;
      const p = add(add(P, c), scale(d, t));
      pos.push(...p);
    }
  };
  ring(A, nA);
  ring(B, nB);
  pos.push(...A, ...B);
  const idx: number[] = [];
  const cA = 2 * sides, cB = 2 * sides + 1;
  for (let k = 0; k < sides; k++) {
    const k1 = (k + 1) % sides;
    idx.push(k, k1, sides + k1, k, sides + k1, sides + k);
    idx.push(cA, k1, k);
    idx.push(cB, sides + k, sides + k1);
  }
  const positions = Float32Array.from(pos);
  const indices = Uint32Array.from(idx);
  const normals = new Float32Array(positions.length);
  // normais por face acumuladas
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const e1: Vec3 = [positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]];
    const e2: Vec3 = [positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]];
    const nn = cross(e1, e2);
    for (const o of [a, b, c]) for (let q = 0; q < 3; q++) normals[o + q] += nn[q];
  }
  for (let i = 0; i < normals.length; i += 3) {
    const l = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= l; normals[i + 1] /= l; normals[i + 2] /= l;
  }
  return { positions, normals, indices };
}

/** Segmentos com cortes em bissetriz nas junções. */
export function planMeshes(plan: FibulaPlan, radius: number): MeshData[] {
  const J = plan.joints;
  const dirs = J.slice(1).map((p, i) => norm(sub(p, J[i])));
  return dirs.map((d, i) => {
    const nA = i === 0 ? d : norm(add(dirs[i - 1], d));
    const nB = i === dirs.length - 1 ? d : norm(add(d, dirs[i + 1]));
    // pequeno afastamento (0,3 mm) nas junções para se distinguirem os segmentos
    const A = add(J[i], scale(d, i === 0 ? 0 : 0.3));
    const B = sub(J[i + 1], scale(d, i === dirs.length - 1 ? 0 : 0.3));
    return segmentMesh(A, B, nA, nB, radius);
  });
}

export interface GuideOptions {
  radius: number;
  /** folga entre o osso e o guia (mm) */
  clearance?: number;
  /** espessura da lâmina de serra + folga (mm) */
  slot?: number;
  /** margem de osso descartada antes do primeiro corte (mm) */
  lead?: number;
  voxel?: number;
  /** perfurações dos implantes na fíbula dadora: posição ao longo do guia (mm) e ângulo à volta do eixo (0° = face do guia, +y) */
  drills?: { x: number; psiDeg: number }[];
  /** diâmetro da broca piloto (mm) */
  drillDiameter?: number;
  /** gravar números dos segmentos e P/D (proximal/distal) na face superior (por omissão: sim) */
  engrave?: boolean;
}

export interface GuidePlan {
  mesh: MeshData;
  /** perfurações com manga no guia / fora do alcance do guia (face medial) */
  drills: { x: number; psiDeg: number; guided: boolean }[];
  /** posição (mm ao longo da fíbula) e inclinação de cada corte */
  cuts: { x: number; tiltDeg: number; rotDeg: number }[];
  lengthMm: number;
}

/**
 * Guia de corte da fíbula: sela que assenta sobre a face lateral da fíbula, com fendas para a serra
 * em cada osteotomia. A fíbula fica ao longo de +x; a cunha da junção j tem ângulo α_j, com o vértice
 * no córtex oposto à direção de flexão (rodada ψ_j à volta do eixo). Gerado por voxelização.
 */
export function cuttingGuide(plan: FibulaPlan, o: GuideOptions): GuidePlan {
  const R = o.radius, cl = o.clearance ?? 0.4, slot = o.slot ?? 1.3, lead = o.lead ?? 10, h = o.voxel ?? 0.4;
  const cuts: { x: number; tiltDeg: number; rotDeg: number }[] = [];
  const planes: { q: Vec3; n: Vec3 }[] = [];
  let x = lead;
  cuts.push({ x, tiltDeg: 0, rotDeg: 0 });
  planes.push({ q: [x, 0, 0], n: [1, 0, 0] });
  for (let i = 0; i < plan.lengths.length; i++) {
    x += plan.lengths[i];
    if (i < plan.wedgeAngles.length) {
      // cunha de fecho: dois planos inclinados ±α/2, que se cruzam no córtex oposto à flexão
      const a = (plan.wedgeAngles[i] * Math.PI) / 180;
      const psi = (plan.wedgeRotations[i] * Math.PI) / 180;
      const b: Vec3 = [0, Math.cos(psi), Math.sin(psi)]; // direção de flexão no referencial da fíbula
      const k = cross([1, 0, 0], b); // eixo de rotação dos planos
      const rotX = (ang: number): Vec3 => {
        const c = Math.cos(ang), s = Math.sin(ang);
        const v: Vec3 = [1, 0, 0];
        return norm(add(add(scale(v, c), scale(cross(k, v), s)), scale(k, dot(k, v) * (1 - c))));
      };
      const apex: Vec3 = [x, -b[1] * R, -b[2] * R];
      planes.push({ q: apex, n: rotX(a / 2) });
      planes.push({ q: apex, n: rotX(-a / 2) });
      cuts.push({ x, tiltDeg: plan.wedgeAngles[i] / 2, rotDeg: plan.wedgeRotations[i] });
      cuts.push({ x, tiltDeg: -plan.wedgeAngles[i] / 2, rotDeg: plan.wedgeRotations[i] });
    } else {
      planes.push({ q: [x, 0, 0], n: [1, 0, 0] });
      cuts.push({ x, tiltDeg: 0, rotDeg: 0 });
    }
  }
  const L = x + lead;
  // grelha local: x ∈ [0, L], y ∈ [−R−1, R+5] (y>0 = face onde assenta o guia), z ∈ [−R−6, R+6]
  // perfurações dos implantes: manga de 6 mm (Ø ext. 6) na metade coberta pelo guia (|ψ| ≤ 98°: inclui a crista quando as cunhas são horizontais)
  const drills = (o.drills ?? []).map((d) => ({ ...d, guided: Math.cos((d.psiDeg * Math.PI) / 180) >= -0.14 }));
  const sleeves = drills.filter((d) => d.guided).map((d) => {
    const ps = (d.psiDeg * Math.PI) / 180;
    const u: Vec3 = [0, Math.cos(ps), Math.sin(ps)];
    return { c: [d.x, u[1] * R, u[2] * R] as Vec3, u };
  });
  const rIn = (o.drillDiameter ?? 2) / 2 + 0.1, rOut = 3, sLen = 6;
  const extra = sleeves.length ? sLen + 1 : 0;
  const x0 = -2, y0 = sleeves.length ? -(rOut + 2) : -1, z0 = -(R + 7 + extra);
  const nx = Math.ceil((L + 4) / h), ny = Math.ceil((R + 7 + extra - y0 - 1) / h), nz = Math.ceil((2 * R + 14 + 2 * extra) / h);
  const f = new Float32Array(nx * ny * nz);
  const flange = 5;
  let p = 0;
  for (let k = 0; k < nz; k++) {
    const z = z0 + k * h;
    for (let j = 0; j < ny; j++) {
      const y = y0 + j * h;
      for (let i = 0; i < nx; i++, p++) {
        const xx = x0 + i * h;
        if (sleeves.length) {
          let sv = 0;
          for (const sl of sleeves) {
            const d: Vec3 = [xx - sl.c[0], y - sl.c[1], z - sl.c[2]];
            const along = dot(d, sl.u);
            if (along < -R - 1 || along > sLen) continue;
            const rho = len(sub(d, scale(sl.u, along)));
            if (rho <= rIn) { sv = -1; break; }
            if (along >= -0.5 && rho <= rOut) sv = 1;
          }
          if (sv === -1) continue;
          if (sv === 1 && Math.hypot(y, z) >= R + cl) {
            f[p] = 1;
            continue;
          }
        }
        if (xx < 0 || xx > L || y < 0 || y > R + 4 || Math.abs(z) > R + flange) continue;
        if (Math.hypot(y, z) < R + cl) continue; // canal do osso
        let inSlot = false;
        if (Math.abs(z) <= R + 1.5) {
          for (const pl of planes) {
            const dd = (xx - pl.q[0]) * pl.n[0] + (y - pl.q[1]) * pl.n[1] + (z - pl.q[2]) * pl.n[2];
            if (Math.abs(dd) <= slot / 2) {
              inSlot = true;
              break;
            }
          }
        }
        if (inSlot) continue;
        f[p] = 1;
      }
    }
  }
  // gravação: números dos segmentos no meio de cada um, P e D nas pontas (0,8 mm de profundidade)
  if (o.engrave !== false) {
    const top = R + 4, depth = 0.8, th = Math.min(5, 2 * R + 6), w = 0.5;
    const marks: { xc: number; strokes: ReturnType<typeof textStrokes> }[] = [];
    let xs = lead;
    plan.lengths.forEach((Ls, i) => {
      marks.push({ xc: xs + Ls / 2, strokes: textStrokes(String(i + 1), th) });
      xs += Ls;
    });
    marks.push({ xc: lead / 2, strokes: textStrokes('P', Math.min(th, lead - 2)) });
    marks.push({ xc: L - lead / 2, strokes: textStrokes('D', Math.min(th, lead - 2)) });
    for (let k = 0; k < nz; k++) {
      const z = z0 + k * h;
      for (let j = 0; j < ny; j++) {
        const y = y0 + j * h;
        if (y < top - depth || y > top + h) continue;
        for (let i = 0; i < nx; i++) {
          const q = i + nx * (j + ny * k);
          if (!f[q]) continue;
          const xx = x0 + i * h;
          for (const m of marks) {
            if (Math.abs(xx - m.xc) > 8) continue;
            // vista de cima (+y): x para a direita, −z para cima
            if (strokeDistance(m.strokes, xx - m.xc, -z) <= w) {
              f[q] = 0;
              break;
            }
          }
        }
      }
    }
  }
  const fb = gaussianBlur3D(f, [nx, ny, nz], 0.6);
  const mesh = taubinSmooth(surfaceNets(fb, [nx, ny, nz], 0.5, [x0, y0, z0], [h, h, h]), 3);
  return { mesh, cuts, lengthMm: L, drills };
}

/** Junta várias malhas numa só. */
export function mergeMeshes(ms: MeshData[]): MeshData {
  let nv = 0, ni = 0;
  for (const m of ms) {
    nv += m.positions.length;
    ni += m.indices.length;
  }
  const positions = new Float32Array(nv), normals = new Float32Array(nv), indices = new Uint32Array(ni);
  let ov = 0, oi = 0;
  for (const m of ms) {
    positions.set(m.positions, ov);
    normals.set(m.normals, ov);
    for (let i = 0; i < m.indices.length; i++) indices[oi + i] = m.indices[i] + ov / 3;
    ov += m.positions.length;
    oi += m.indices.length;
  }
  return { positions, normals, indices };
}

/** STL binário a partir de uma malha (mm). */
export function toSTL(m: MeshData, name = 'surgiplan'): ArrayBuffer {
  const nt = m.indices.length / 3;
  const buf = new ArrayBuffer(84 + 50 * nt);
  const dv = new DataView(buf);
  const hdr = new TextEncoder().encode(name.slice(0, 79));
  new Uint8Array(buf, 0, 80).set(hdr);
  dv.setUint32(80, nt, true);
  let o = 84;
  const P = m.positions;
  for (let t = 0; t < nt; t++) {
    const a = m.indices[3 * t] * 3, b = m.indices[3 * t + 1] * 3, c = m.indices[3 * t + 2] * 3;
    const n = norm(cross([P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]));
    for (const v of [...n, P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[c], P[c + 1], P[c + 2]]) {
      dv.setFloat32(o, v, true);
      o += 4;
    }
    dv.setUint16(o, 0, true);
    o += 2;
  }
  return buf;
}
