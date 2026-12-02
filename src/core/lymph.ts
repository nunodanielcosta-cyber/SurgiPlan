/**
 * Deteção ASSISTIDA de adenopatias cervicais (candidatos a confirmar pelo cirurgião).
 *
 * Não há modelo aberto de IA para gânglios cervicais; usamos critérios de imagem:
 *  - tecido de densidade de partes moles (TAC: 10–95 HU) fora das estruturas conhecidas
 *    (músculos, glândulas, vasos… segmentados pela IA), longe da pele;
 *  - abertura morfológica e componentes conexas;
 *  - forma globosa (alongamento limitado), dimensão 4–45 mm, rodeado por gordura;
 *  - medição do eixo curto axial (critério habitual ≥ 10 mm; ≥ 11 mm no nível II), necrose central;
 *  - nível ganglionar I–VI pelos marcos anatómicos (Som et al., 1999), quando disponíveis.
 */
import { LABEL_SOFT } from './labels';
import type { Vec3, Volume } from './volume';

export interface NodeCandidate {
  center: Vec3;
  voxels: Int32Array;
  volumeMm3: number;
  shortAxisMm: number;
  longAxisMm: number;
  meanHU: number;
  necrosis: boolean;
  side: 'dta.' | 'esq.' | 'mediano';
  level: string;
  suspicious: boolean;
  reasons: string[];
}

export interface NodeOptions {
  zMin: number;
  zMax: number;
  huLo?: number;
  huHi?: number;
  minDiam?: number;
  maxDiam?: number;
  midX: number;
  /** profundidade mínima a partir da pele (mm) */
  minDepth?: number;
}

/** Marcos anatómicos, a partir das estruturas nomeadas (nomes em português). */
export interface Landmarks {
  hyoidZ?: number;
  cricoidBottomZ?: number;
  claviculeTopZ?: number;
  /** por lado: listas de voxels (índices) de cada estrutura */
  scm: { dta?: number[]; esq?: number[] };
  subm: { dta?: number[]; esq?: number[] };
  carotid: { dta?: number[]; esq?: number[] };
  jugular: { dta?: number[]; esq?: number[] };
}

const SIDE = (name: string): 'dta' | 'esq' | null => (/\bdta\.?$/.test(name) ? 'dta' : /\besq\.?$/.test(name) ? 'esq' : null);

export function landmarks(vol: Volume, structs: Uint8Array, names: Map<number, string>): Landmarks {
  const L: Landmarks = { scm: {}, subm: {}, carotid: {}, jugular: {} };
  const byId = new Map<number, number[]>();
  for (let i = 0; i < structs.length; i++) {
    const s = structs[i];
    if (!s) continue;
    let a = byId.get(s);
    if (!a) byId.set(s, (a = []));
    a.push(i);
  }
  const zOf = (id: number) => vol.origin[2] + Math.floor(id / (vol.dims[0] * vol.dims[1])) * vol.spacing[2];
  for (const [id, vox] of byId) {
    const n = (names.get(id) ?? '').toLowerCase();
    const side = SIDE(n);
    if (n.includes('hioide')) L.hyoidZ = vox.reduce((a, v) => a + zOf(v), 0) / vox.length;
    else if (n.includes('cricoide')) L.cricoidBottomZ = Math.min(...vox.map(zOf));
    else if (n.includes('clavícula')) L.claviculeTopZ = Math.max(L.claviculeTopZ ?? -Infinity, Math.max(...vox.map(zOf)));
    else if (side && n.includes('esternocleidomastoideu')) L.scm[side] = vox;
    else if (side && n.includes('submandibular')) L.subm[side] = vox;
    else if (side && n.includes('carótida') && !n.includes('externa')) L.carotid[side] = [...(L.carotid[side] ?? []), ...vox];
    else if (side && n.includes('jugular')) L.jugular[side] = vox;
  }
  return L;
}

/** Extremos de uma estrutura perto de uma cota z (±tol mm): {maxY, minAbsDx}. */
function sliceExtent(vol: Volume, vox: number[] | undefined, z: number, midX: number, tol = 4) {
  if (!vox) return null;
  const [nx, ny] = vol.dims;
  let maxY = -Infinity, minY = Infinity, minAbsDx = Infinity, n = 0;
  for (const id of vox) {
    const k = Math.floor(id / (nx * ny));
    const zz = vol.origin[2] + k * vol.spacing[2];
    if (Math.abs(zz - z) > tol) continue;
    const i = id % nx, j = Math.floor(id / nx) % ny;
    const x = vol.origin[0] + i * vol.spacing[0], y = vol.origin[1] + j * vol.spacing[1];
    maxY = Math.max(maxY, y);
    minY = Math.min(minY, y);
    minAbsDx = Math.min(minAbsDx, Math.abs(x - midX));
    n++;
  }
  return n ? { maxY, minY, minAbsDx } : null;
}

export function classifyLevel(vol: Volume, L: Landmarks, c: Vec3, midX: number): { level: string; side: 'dta.' | 'esq.' | 'mediano' } {
  const dx = c[0] - midX;
  const sideKey: 'dta' | 'esq' = dx < 0 ? 'dta' : 'esq'; // LPS: x+ = esquerda
  const side = Math.abs(dx) < 6 ? 'mediano' : (`${sideKey}.` as 'dta.' | 'esq.');
  if (L.hyoidZ === undefined) return { level: 'indeterminado (sem hioide)', side };
  const z = c[2], y = c[1];
  const scm = sliceExtent(vol, L.scm[sideKey], z, midX);
  const car = sliceExtent(vol, L.carotid[sideKey], z, midX);
  const medialLimit = car ? car.minAbsDx : 18; // margem medial da carótida (ou ~18 mm)
  const cric = L.cricoidBottomZ ?? L.hyoidZ - 35;
  // abaixo do hioide, medial às carótidas: compartimento central (VI; VII abaixo do manúbrio)
  if (z <= L.hyoidZ && Math.abs(dx) < medialLimit)
    return { level: L.claviculeTopZ !== undefined && z < L.claviculeTopZ - 10 ? 'VII' : 'VI', side };
  // nível V: posterior ao bordo posterior do ECM
  if (scm && y > scm.maxY) return { level: z > cric ? 'VA' : 'VB', side };
  if (z > L.hyoidZ) {
    const subm = sliceExtent(vol, L.subm[sideKey], z, midX, 12);
    if (subm && y < subm.maxY) return { level: Math.abs(dx) < 12 ? 'IA' : 'IB', side: Math.abs(dx) < 12 ? 'mediano' : side };
    const ij = sliceExtent(vol, L.jugular[sideKey], z, midX);
    return { level: ij && y > ij.maxY ? 'IIB' : 'IIA', side };
  }
  if (z > cric) return { level: 'III', side };
  return { level: 'IV', side };
}

export function detectNodes(
  vol: Volume,
  labels: Uint8Array,
  structs: Uint8Array | null,
  depth: Uint16Array,
  names: Map<number, string>,
  o: NodeOptions,
): NodeCandidate[] {
  const [nx, ny, nz] = vol.dims;
  const sp = vol.spacing;
  const huLo = o.huLo ?? 10, huHi = o.huHi ?? 95, minDepth = (o.minDepth ?? 3) * 10;
  const k0 = Math.max(0, Math.floor((o.zMin - vol.origin[2]) / sp[2])), k1 = Math.min(nz - 1, Math.ceil((o.zMax - vol.origin[2]) / sp[2]));
  const sl = nx * ny;
  // 1) máscara de candidatos (média 3×3×3 para reduzir ruído)
  const m = new Uint8Array(nx * ny * nz);
  for (let k = Math.max(1, k0); k <= Math.min(nz - 2, k1); k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const id = i + nx * (j + ny * k);
        if (labels[id] !== LABEL_SOFT || (structs && structs[id]) || depth[id] < minDepth) continue;
        let s = 0;
        for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) s += vol.data[id + di + nx * dj + sl * dk];
        const v = s / 27;
        if (v >= huLo && v <= huHi) m[id] = 1;
      }
  // 2) abertura morfológica (erosão + dilatação, 6-vizinhança)
  const er = new Uint8Array(m.length);
  for (let id = sl; id < m.length - sl; id++)
    if (m[id] && m[id - 1] && m[id + 1] && m[id - nx] && m[id + nx] && m[id - sl] && m[id + sl]) er[id] = 1;
  const op = new Uint8Array(m.length);
  for (let id = sl; id < m.length - sl; id++)
    if (er[id] || ((er[id - 1] || er[id + 1] || er[id - nx] || er[id + nx] || er[id - sl] || er[id + sl]) && m[id])) op[id] = 1;
  // 3) componentes conexas
  const comp = new Int32Array(m.length);
  const out: NodeCandidate[] = [];
  const vv = sp[0] * sp[1] * sp[2];
  const minD = o.minDiam ?? 4, maxD = o.maxDiam ?? 45;
  let cid = 0;
  const queue = new Int32Array(m.length);
  const L = landmarks(vol, structs ?? new Uint8Array(labels.length), names);
  for (let s = 0; s < op.length; s++) {
    if (!op[s] || comp[s]) continue;
    cid++;
    let head = 0, tail = 0;
    queue[tail++] = s;
    comp[s] = cid;
    while (head < tail) {
      const p = queue[head++];
      for (const q of [p - 1, p + 1, p - nx, p + nx, p - sl, p + sl]) {
        if (q < 0 || q >= op.length || !op[q] || comp[q]) continue;
        comp[q] = cid;
        queue[tail++] = q;
      }
    }
    const coreN = tail; // núcleo (sem o bordo de volume parcial): usado para a densidade e a necrose
    // recupera a extensão real (a abertura encolhe o objeto e o bordo tem volume parcial):
    // dilatação condicionada a meia distância entre gordura e partes moles (≈ −20 HU)
    for (let it = 0; it < 3; it++) {
      const end = tail;
      for (let h = 0; h < end; h++) {
        const p = queue[h];
        for (const q of [p - 1, p + 1, p - nx, p + nx, p - sl, p + sl]) {
          if (q < 0 || q >= m.length || comp[q]) continue;
          if (!(m[q] || (vol.data[q] >= -20 && vol.data[q] <= huHi + 40 && (!structs || !structs[q]) && labels[q] !== 0))) continue;
          comp[q] = cid;
          queue[tail++] = q;
        }
      }
    }
    const n = tail;
    const vol3 = n * vv;
    const dEq = Math.cbrt((6 * vol3) / Math.PI);
    if (dEq < minD || dEq > maxD) continue;
    // estatística: centróide, PCA, HU, gordura à volta
    let cx = 0, cy = 0, cz = 0;
    const P: Vec3[] = [];
    for (let q = 0; q < n; q++) {
      const id = queue[q];
      const i = id % nx, j = Math.floor(id / nx) % ny, k = Math.floor(id / sl);
      const pt: Vec3 = [vol.origin[0] + i * sp[0], vol.origin[1] + j * sp[1], vol.origin[2] + k * sp[2]];
      P.push(pt);
      cx += pt[0]; cy += pt[1]; cz += pt[2];
    }
    cx /= n; cy /= n; cz /= n;
    // densidade e necrose no núcleo, com média 3×3×3 (o ruído da TAC isolado não é necrose)
    let hu = 0, low = 0;
    for (let q = 0; q < coreN; q++) {
      const id = queue[q];
      let s3 = 0;
      for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) s3 += vol.data[id + di + nx * dj + sl * dk];
      const v3 = s3 / 27;
      hu += v3;
      if (v3 < 20) low++;
    }
    hu /= Math.max(1, coreN);
    const C = [0, 0, 0, 0, 0, 0];
    for (const pt of P) {
      const a = pt[0] - cx, b = pt[1] - cy, c = pt[2] - cz;
      C[0] += a * a; C[1] += a * b; C[2] += a * c; C[3] += b * b; C[4] += b * c; C[5] += c * c;
    }
    const ev = sym3Eigen(C.map((x) => x / n));
    if (Math.sqrt(ev[0] / Math.max(1e-6, ev[2])) > 3.5) continue; // demasiado alongado (músculo, vaso)
    let boundary = 0, fat = 0;
    for (let q = 0; q < n; q++) {
      const id = queue[q];
      for (const st of [1, -1, nx, -nx, sl, -sl]) {
        const nb = id + st;
        if (comp[nb] === cid) continue;
        boundary++;
        // gordura a 1–3 voxels do bordo (o bordo tem volume parcial)
        const far = [nb, nb + st, nb + 2 * st].filter((q) => q >= 0 && q < vol.data.length);
        if (Math.min(...far.map((q) => vol.data[q])) < -30) fat++;
      }
    }
    if (boundary === 0 || fat / boundary < 0.25) continue;
    // eixo curto/longo no plano axial que passa pelo centróide
    const kc = Math.round((cz - vol.origin[2]) / sp[2]);
    let sx = 0, sy = 0, c2 = 0;
    const xy: [number, number][] = [];
    for (const pt of P) if (Math.round((pt[2] - vol.origin[2]) / sp[2]) === kc) xy.push([pt[0], pt[1]]);
    for (const [x, y] of xy) {
      sx += x;
      sy += y;
      c2++;
    }
    let shortAx = dEq, longAx = dEq;
    if (c2 >= 3) {
      const mx = sx / c2, my = sy / c2;
      let a = 0, b = 0, d = 0;
      for (const [x, y] of xy) {
        a += (x - mx) ** 2; b += (x - mx) * (y - my); d += (y - my) ** 2;
      }
      a /= c2; b /= c2; d /= c2;
      const tr = a + d, det = a * d - b * b, disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
      // elipse uniforme: variância = r²/4 → diâmetro = 4σ
      shortAx = 4 * Math.sqrt(Math.max(0, tr / 2 - disc));
      longAx = 4 * Math.sqrt(tr / 2 + disc);
    }
    const center: Vec3 = [cx, cy, cz];
    const { level, side } = classifyLevel(vol, L, center, o.midX);
    // necrose: área hipodensa central (≥ 10 % do núcleo abaixo de 20 HU, com o resto a captar)
    const necrosis = coreN > 0 && low / coreN > 0.1 && hu > 30 && shortAx >= 8;
    const reasons: string[] = [];
    const thr = level.startsWith('II') ? 11 : 10;
    if (shortAx >= thr) reasons.push(`eixo curto ≥ ${thr} mm`);
    if (necrosis) reasons.push('possível necrose central');
    if (shortAx >= 8 && shortAx / longAx > 0.8) reasons.push('forma arredondada');
    out.push({
      center, voxels: Int32Array.from(queue.subarray(0, n)), volumeMm3: vol3, shortAxisMm: shortAx, longAxisMm: longAx,
      meanHU: hu, necrosis, side, level, suspicious: reasons.length > 0, reasons,
    });
  }
  return out.sort((a, b) => b.shortAxisMm - a.shortAxisMm);
}

/** Valores próprios de uma matriz simétrica 3×3 [xx, xy, xz, yy, yz, zz], por ordem decrescente. */
function sym3Eigen(c: number[]): [number, number, number] {
  const [a, b, d, e, f, g] = c; // [[a b d][b e f][d f g]]
  const p1 = b * b + d * d + f * f;
  if (p1 < 1e-12) return [a, e, g].sort((x, y) => y - x) as [number, number, number];
  const q = (a + e + g) / 3;
  const p2 = (a - q) ** 2 + (e - q) ** 2 + (g - q) ** 2 + 2 * p1;
  const p = Math.sqrt(p2 / 6);
  const B = [(a - q) / p, b / p, d / p, (e - q) / p, f / p, (g - q) / p];
  const detB = B[0] * (B[3] * B[5] - B[4] * B[4]) - B[1] * (B[1] * B[5] - B[4] * B[2]) + B[2] * (B[1] * B[4] - B[3] * B[2]);
  const r = Math.max(-1, Math.min(1, detB / 2));
  const phi = Math.acos(r) / 3;
  const e1 = q + 2 * p * Math.cos(phi), e3 = q + 2 * p * Math.cos(phi + (2 * Math.PI) / 3);
  return [e1, 3 * q - e1 - e3, e3];
}
