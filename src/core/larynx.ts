/**
 * Laringe e hipofaringe: referências anatómicas a partir da TAC, subsítios do tumor e apoio ao
 * estadiamento T (TNM 8.ª ed.), simulação de laringectomias com critérios de elegibilidade, defeito
 * faríngeo, margem inferior/extensões, traqueostoma e prótese fonatória, exposição transoral e
 * percurso para endoscopia virtual.
 *
 * Tudo são estimativas geométricas para apoiar (não substituir) a decisão clínica: a mobilidade das
 * cordas, a infiltração mucosa superficial e a invasão cartilagínea fina não se veem com segurança na
 * TAC — a aplicação pede esses dados e assinala as medidas incertas.
 */
import { LABEL_AIR, LABEL_BONE, LABEL_NONE } from './labels';
import { chamferDistance } from './segmentation';
import type { Diff } from './edits';
import type { Vec3, Volume } from './volume';

type Names = Map<number, string>;
type Grid = Pick<Volume, 'dims' | 'spacing' | 'origin'>;

export interface LarynxInput {
  vol: Volume;
  labels: Uint8Array;
  structs: Uint8Array | null;
  names: Names;
  midX: number;
}

/** Medidas por corte axial (z) da laringe/hipofaringe. */
export interface LarynxSlice {
  z: number;
  /** lúmen junto à linha média (|dx| < 6 mm) */
  cy: number;
  yAnt: number;
  yPost: number;
  /** meia largura do lúmen (mm) */
  halfW: number;
  areaMm2: number;
  /** fronteira posterior da laringe (atrás dela é hipofaringe) */
  yPostLar: number;
  /** face anterior dos corpos vertebrais na linha média */
  yPrev: number;
  /** face anterior da cartilagem (tiroide/cricoide) na linha média */
  yFront: number;
  /** meia largura exterior da cartilagem tiroide/cricoide */
  wOuter: number;
  /** lúmen medido neste corte (false = interpolado) */
  measured: boolean;
}

export interface LarynxFrame {
  midX: number;
  hyoidZ: number;
  notchZ: number;
  thyroidBottomZ: number;
  cricoidTopAntZ: number;
  cricoidLaminaTopZ: number;
  cricoidBottomZ: number;
  cricoidPostY: number;
  /** plano glótico (bordo livre das cordas vocais) */
  zg: number;
  /** fúrcula esternal (se houver clavículas segmentadas) */
  sternalNotchZ?: number;
  slices: LarynxSlice[];
  /** passo entre cortes (mm) */
  dz: number;
  missing: string[];
  notes: string[];
}

export const findIds = (names: Names, re: RegExp) => new Set([...names].filter(([, n]) => re.test(n)).map(([id]) => id));

export function voxPos(g: Grid, id: number): Vec3 {
  const [nx, ny] = g.dims;
  const i = id % nx, j = Math.floor(id / nx) % ny, k = Math.floor(id / (nx * ny));
  return [g.origin[0] + i * g.spacing[0], g.origin[1] + j * g.spacing[1], g.origin[2] + k * g.spacing[2]];
}

function collect(structs: Uint8Array | null, ids: Set<number>, g: Grid): Vec3[] {
  const out: Vec3[] = [];
  if (!structs || !ids.size) return out;
  for (let i = 0; i < structs.length; i++) if (ids.has(structs[i])) out.push(voxPos(g, i));
  return out;
}

const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);

/** Interpola valores em falta (NaN) pelo vizinho válido mais próximo / linear. */
function fill(a: number[], def: number): number[] {
  const idx = a.map((v, i) => (Number.isFinite(v) ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return a.map(() => def);
  return a.map((v, i) => {
    if (Number.isFinite(v)) return v;
    let lo = -1, hi = -1;
    for (const j of idx) {
      if (j < i) lo = j;
      else if (hi < 0) hi = j;
    }
    if (lo < 0) return a[hi];
    if (hi < 0) return a[lo];
    const t = (i - lo) / (hi - lo);
    return a[lo] * (1 - t) + a[hi] * t;
  });
}

/** Referências da laringe (hioide, cartilagens, glote, lúmen e parede posterior por corte). */
export function larynxFrame(inp: LarynxInput): LarynxFrame | null {
  const { vol, labels, structs, names, midX } = inp;
  const [nx, ny, nz] = vol.dims, sp = vol.spacing, o = vol.origin;
  const missing: string[] = [], notes: string[] = [];
  const hy = collect(structs, findIds(names, /hioide/i), vol);
  const th = collect(structs, findIds(names, /cartilagem tiroide/i), vol);
  const cr = collect(structs, findIds(names, /cricoide/i), vol);
  const cl = collect(structs, findIds(names, /clavícula/i), vol);
  if (!th.length) missing.push('cartilagem tiroide');
  if (!cr.length) missing.push('cartilagem cricoide');
  if (!hy.length) missing.push('osso hioide');
  if (!th.length || !cr.length) return null;
  const near = (ps: Vec3[], d: number) => ps.filter((p) => Math.abs(p[0] - midX) <= d);
  const thMid = near(th, 8).length ? near(th, 8) : th;
  const notchZ = Math.max(...thMid.map((p) => p[2]));
  const thCy = mean(th.map((p) => p[1]));
  const thAnt = thMid.filter((p) => p[1] < thCy);
  const thyroidBottomZ = Math.min(...(thAnt.length ? thAnt : thMid).map((p) => p[2]));
  const crCy = mean(cr.map((p) => p[1]));
  const cricoidBottomZ = Math.min(...cr.map((p) => p[2]));
  const crAnt = cr.filter((p) => p[1] < crCy), crPost = cr.filter((p) => p[1] >= crCy);
  const cricoidTopAntZ = crAnt.length ? Math.max(...near(crAnt, 6).concat(crAnt.length && !near(crAnt, 6).length ? crAnt : []).map((p) => p[2])) : Math.max(...cr.map((p) => p[2]));
  const cricoidLaminaTopZ = crPost.length ? Math.max(...crPost.map((p) => p[2])) : cricoidTopAntZ;
  const cricoidPostY = crPost.length ? Math.max(...near(crPost, 8).concat(near(crPost, 8).length ? [] : crPost).map((p) => p[1])) : crCy + 12;
  const hyoidZ = hy.length ? mean(hy.map((p) => p[2])) : notchZ + 12;
  let sternalNotchZ: number | undefined;
  if (cl.length) {
    const med = cl.filter((p) => Math.abs(p[0] - midX) < 45);
    if (med.length) sternalNotchZ = Math.max(...med.map((p) => p[2]));
  }

  // ---------------- cortes: do 4.º anel traqueal até acima do hioide
  const zLo = cricoidBottomZ - 40, zHi = hyoidZ + 30;
  const k0 = Math.max(0, Math.floor((zLo - o[2]) / sp[2])), k1 = Math.min(nz - 1, Math.ceil((zHi - o[2]) / sp[2]));
  const i0 = Math.max(0, Math.floor((midX - 25 - o[0]) / sp[0])), i1 = Math.min(nx - 1, Math.ceil((midX + 25 - o[0]) / sp[0]));
  const iMid = Math.round((midX - o[0]) / sp[0]);
  const yRef = crCy;
  const j0 = Math.max(0, Math.floor((yRef - 30 - o[1]) / sp[1])), j1 = Math.min(ny - 1, Math.ceil((yRef + 28 - o[1]) / sp[1]));
  // cartilagem por corte
  const cartByK = new Map<number, Vec3[]>();
  for (const p of [...th, ...cr]) {
    const k = Math.round((p[2] - o[2]) / sp[2]);
    let a = cartByK.get(k);
    if (!a) cartByK.set(k, (a = []));
    a.push(p);
  }
  const rowAir = new Uint8Array(j1 - j0 + 1);
  const raw: { z: number; cy: number; yAnt: number; yPost: number; halfW: number; area: number; yPrev: number; yFront: number; wOuter: number }[] = [];
  for (let k = k0; k <= k1; k++) {
    const z = o[2] + k * sp[2];
    let n = 0, sy = 0, ya = Infinity, yp = -Infinity, xa = Infinity, xb = -Infinity;
    rowAir.fill(0);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        if (labels[i + nx * (j + ny * k)] !== LABEL_AIR) continue;
        const x = o[0] + i * sp[0], y = o[1] + j * sp[1];
        if (Math.abs(x - midX) < 6) {
          ya = Math.min(ya, y);
          rowAir[j - j0] = 1;
        }
        n++;
        sy += y;
        xa = Math.min(xa, x);
        xb = Math.max(xb, x);
      }
    // parede posterior do lúmen: fim da primeira faixa contínua de ar (não confundir com o ar do esófago)
    if (Number.isFinite(ya)) {
      let j = Math.round((ya - o[1]) / sp[1]) - j0;
      // tolera falhas até ~3 mm (tumor ou secreções no lúmen); a parede traqueoesofágica é mais espessa
      const gapMax = Math.max(1, Math.round(3 / sp[1]));
      for (let q = j + 1; q < rowAir.length && q - j <= gapMax + 1; q++) if (rowAir[q]) j = q;
      yp = o[1] + (j + j0) * sp[1];
    }
    // face anterior da coluna: primeiro osso na linha média atrás do lúmen
    let yPrev = NaN;
    const jStart = Number.isFinite(yp) ? Math.round((yp - o[1]) / sp[1]) + 2 : Math.round((yRef + 6 - o[1]) / sp[1]);
    for (let j = Math.max(0, jStart); j < Math.min(ny, jStart + Math.round(70 / sp[1])); j++)
      if (labels[iMid + nx * (j + ny * k)] === LABEL_BONE && !(structs && cartIdsHas(structs[iMid + nx * (j + ny * k)], names))) {
        yPrev = o[1] + j * sp[1];
        break;
      }
    const cart = cartByK.get(k) ?? [];
    const cm = cart.filter((p) => Math.abs(p[0] - midX) < 6 && p[1] < (Number.isFinite(ya) ? ya : yRef));
    raw.push({
      z,
      cy: n ? sy / n : NaN,
      yAnt: Number.isFinite(ya) ? ya : NaN,
      yPost: Number.isFinite(yp) ? yp : NaN,
      halfW: n ? Math.max(midX - xa, xb - midX) + sp[0] / 2 : NaN,
      area: n * sp[0] * sp[1],
      yPrev,
      yFront: cm.length ? Math.min(...cm.map((p) => p[1])) : NaN,
      wOuter: cart.length ? Math.max(...cart.map((p) => Math.abs(p[0] - midX))) : NaN,
    });
  }
  if (raw.filter((r) => Number.isFinite(r.yAnt)).length < 5) {
    notes.push('Lúmen laríngeo pouco visível (ar interno insuficiente junto à linha média).');
    if (raw.filter((r) => Number.isFinite(r.yAnt)).length < 2) return null;
  }
  const cy = fill(raw.map((r) => r.cy), yRef);
  const yAnt = fill(raw.map((r) => r.yAnt), yRef - 8);
  // máximo local (±2 cortes): um tumor que ocupa o lúmen num corte não encurta a laringe
  const yPostRaw = raw.map((r, i) => {
    if (!Number.isFinite(r.yPost)) return NaN;
    let m = r.yPost;
    for (let q = Math.max(0, i - 2); q <= Math.min(raw.length - 1, i + 2); q++) if (Number.isFinite(raw[q].yPost)) m = Math.max(m, raw[q].yPost);
    return m;
  });
  const yPost = fill(yPostRaw, yRef + 4);
  const halfW = fill(raw.map((r) => r.halfW), 7);
  const yPrevF = fill(raw.map((r) => r.yPrev), yRef + 40);
  const yFront = fill(raw.map((r) => r.yFront), yRef - 16);
  const wOuter = fill(raw.map((r) => (r.wOuter > 4 ? r.wOuter : NaN)), 18);
  if (raw.every((r) => !Number.isFinite(r.yPrev))) notes.push('Coluna cervical não encontrada atrás da faringe: parede posterior estimada.');

  const slices: LarynxSlice[] = raw.map((r, i) => {
    const z = r.z;
    // fronteira posterior da laringe: lâmina da cricoide (até ao seu topo); acima, aritenoides/pregas ariepiglóticas (+4 mm)
    const yPostLar = z <= cricoidLaminaTopZ && z >= cricoidBottomZ ? Math.max(cricoidPostY + 1, yPost[i] + 2) : yPost[i] + 4;
    return { z, cy: cy[i], yAnt: yAnt[i], yPost: yPost[i], halfW: halfW[i], areaMm2: r.area, yPostLar, yPrev: Math.max(yPrevF[i], yPostLar + 3), yFront: Math.min(yFront[i], yAnt[i] - 2), wOuter: wOuter[i], measured: Number.isFinite(r.yAnt) };
  });

  // ---------------- plano glótico: a meio da altura anterior da cartilagem tiroide, refinado pelo corte
  // mais estreito (largura transversal) até ±4 mm
  let zg = (notchZ + thyroidBottomZ) / 2;
  const cand = slices.filter((s) => s.measured && Math.abs(s.z - zg) <= 4);
  if (cand.length) zg = cand.reduce((a, s) => (s.halfW < a.halfW ? s : a)).z;
  zg = Math.max(cricoidTopAntZ + 3, Math.min(notchZ - 5, zg));
  return { midX, hyoidZ, notchZ, thyroidBottomZ, cricoidTopAntZ, cricoidLaminaTopZ, cricoidBottomZ, cricoidPostY, zg, sternalNotchZ, slices, dz: sp[2], missing, notes };
}

let cartCache: { names: Names; ids: Set<number> } | null = null;
function cartIdsHas(id: number, names: Names): boolean {
  if (!id) return false;
  if (!cartCache || cartCache.names !== names) cartCache = { names, ids: findIds(names, /cartilagem|hioide/i) };
  return cartCache.ids.has(id);
}

/** Corte mais próximo de z. */
export function sliceAt(f: LarynxFrame, z: number): LarynxSlice {
  const i = Math.max(0, Math.min(f.slices.length - 1, Math.round((z - f.slices[0].z) / f.dz)));
  return f.slices[i];
}

// ------------------------------------------------------------------ subsítios
export type Subsite =
  | 'supraglote'
  | 'glote'
  | 'subglote'
  | 'seio piriforme direito'
  | 'seio piriforme esquerdo'
  | 'parede posterior da hipofaringe'
  | 'região retrocricoide'
  | 'orofaringe / base da língua'
  | 'traqueia'
  | 'esófago cervical';

export const LARYNX_SUBSITES: Subsite[] = ['supraglote', 'glote', 'subglote'];
export const HYPO_SUBSITES: Subsite[] = ['seio piriforme direito', 'seio piriforme esquerdo', 'parede posterior da hipofaringe', 'região retrocricoide'];

/** Subsítio de um ponto (LPS, mm). x+ = esquerda do doente. */
export function classifyPoint(f: LarynxFrame, p: Vec3): Subsite {
  const [x, y, z] = p;
  const dx = x - f.midX;
  const s = sliceAt(f, z);
  if (z > f.hyoidZ + 8) return 'orofaringe / base da língua';
  if (z < f.cricoidBottomZ) return y > s.yPost + 2 ? 'esófago cervical' : 'traqueia';
  const side: Subsite = dx < 0 ? 'seio piriforme direito' : 'seio piriforme esquerdo';
  if (y > s.yPostLar) {
    if (y > s.yPrev - 7) return 'parede posterior da hipofaringe';
    if (z <= f.cricoidLaminaTopZ + 2 && Math.abs(dx) < 14) return 'região retrocricoide';
    return side;
  }
  // seios piriformes ao lado da laringe supraglótica (entre a prega ariepiglótica e a lâmina da tiroide)
  if (z > f.zg + 2 && Math.abs(dx) > s.halfW + 5 && y > s.cy) return side;
  if (z > f.zg + 2) return 'supraglote';
  if (z >= f.zg - 5) return 'glote';
  return 'subglote';
}

export interface TumorExtent {
  /** estruturas «tumor» consideradas (as da laringe/hipofaringe) */
  ids?: number[];
  voxels: number;
  volumeCm3: number;
  maxDiameterMm: number;
  /** endo: envolvimento visto só na endoscopia (pct 0) */
  bySubsite: { subsite: Subsite; pct: number; endo?: boolean }[];
  /** subsítios supraglóticos finos vistos na endoscopia (epiglote, pregas ariepiglóticas, aritenoide, bandas) */
  supraSubsites?: string[];
  /** cordas vocais envolvidas na endoscopia */
  cords?: ('direita' | 'esquerda')[];
  /** local primário (laringe: supraglote/glote/subglote; hipofaringe) */
  site: 'supraglote' | 'glote' | 'subglote' | 'hipofaringe';
  zMin: number;
  zMax: number;
  crossesMidline: boolean;
  anteriorCommissure: boolean;
  posteriorCommissure: boolean;
  preEpiglotticMm: number;
  paraglotticMm: number;
  subglotticExtMm: number;
  supraglotticExtMm: number;
  /** distância mínima às cartilagens (mm; 0 = contacto) */
  thyroidCartMm: number;
  cricoidMm: number;
  hyoidMm: number;
  thyroidGlandMm: number;
  /** voxels fora do esqueleto laríngeo (à frente ou por fora das lâminas) */
  extralaryngealMm3: number;
  esophagus: boolean;
  /** distância à face anterior da coluna (mm) */
  prevertebralMm: number;
  /** envolvimento das carótidas (fração da circunferência em contacto) */
  carotids: { name: string; pct: number }[];
  /** distâncias da margem inferior (mm; + = tumor acima da referência) */
  toCricoidBottomMm: number;
  toSternalNotchMm?: number;
  toHyoidMm: number;
  side: 'direito' | 'esquerdo' | 'bilateral';
}

export function tumorIdsFrom(names: Names): Set<number> {
  return findIds(names, /tumor|neoplasia|lesão/i);
}

function distFromIds(structs: Uint8Array, ids: Set<number>, g: Grid, max: number): Float32Array | null {
  if (!ids.size) return null;
  const seed = new Uint8Array(structs.length);
  let any = false;
  for (let i = 0; i < structs.length; i++)
    if (ids.has(structs[i])) {
      seed[i] = 1;
      any = true;
    }
  return any ? chamferDistance(seed, g.dims, g.spacing, max) : null;
}

export function tumorExtent(inp: LarynxInput, f: LarynxFrame, tumorIds: Set<number>): TumorExtent | null {
  const { vol, structs, names } = inp;
  if (!structs || !tumorIds.size) return null;
  // com vários tumores marcados (ex.: parótida, orofaringe), só contam os da laringe/hipofaringe
  const cs = new Map<number, [number, number, number, number]>();
  for (let i = 0; i < structs.length; i++) {
    if (!tumorIds.has(structs[i])) continue;
    const p = voxPos(vol, i);
    const c = cs.get(structs[i]) ?? [0, 0, 0, 0];
    c[0] += p[0];
    c[1] += p[1];
    c[2] += p[2];
    c[3]++;
    cs.set(structs[i], c);
  }
  const yBack = Math.max(...f.slices.map((s) => s.yPrev));
  const ids = new Set([...cs].filter(([, c]) => {
    const z = c[2] / c[3], x = c[0] / c[3], y = c[1] / c[3];
    return z <= f.hyoidZ + 20 && z >= f.cricoidBottomZ - 40 && Math.abs(x - f.midX) < 35 && y < yBack;
  }).map(([id]) => id));
  if (!ids.size) return null;
  tumorIds = ids;
  const pts: Vec3[] = [];
  const tIdx: number[] = [];
  for (let i = 0; i < structs.length; i++)
    if (tumorIds.has(structs[i])) {
      tIdx.push(i);
      pts.push(voxPos(vol, i));
    }
  if (!pts.length) return null;
  const vmm3 = vol.spacing[0] * vol.spacing[1] * vol.spacing[2];
  const counts = new Map<Subsite, number>();
  let preEpi = 0, para = 0, ac = false, pc = false, left = 0, right = 0, extra = 0, eso = false;
  let zMin = Infinity, zMax = -Infinity, larZMin = Infinity, larZMax = -Infinity;
  for (const p of pts) {
    const sub = classifyPoint(f, p);
    counts.set(sub, (counts.get(sub) ?? 0) + 1);
    const s = sliceAt(f, p[2]);
    const dx = p[0] - f.midX;
    if (dx < -2) right++;
    if (dx > 2) left++;
    zMin = Math.min(zMin, p[2]);
    zMax = Math.max(zMax, p[2]);
    if (LARYNX_SUBSITES.includes(sub)) {
      larZMin = Math.min(larZMin, p[2]);
      larZMax = Math.max(larZMax, p[2]);
    }
    if (sub === 'esófago cervical') eso = true;
    // espaço pré-epiglótico: à frente do lúmen supraglótico, dentro do esqueleto (atrás da tiroide/membrana)
    if (p[2] > f.zg + 5 && p[2] < f.hyoidZ + 6 && Math.abs(dx) < 10 && p[1] < s.yAnt - 2 && p[1] > s.yFront) preEpi = Math.max(preEpi, s.yAnt - p[1]);
    // espaço paraglótico: por fora do lúmen glótico/supraglótico, por dentro das lâminas
    if (p[2] >= f.zg - 5 && p[2] <= f.zg + 10 && Math.abs(dx) > s.halfW + 3 && Math.abs(dx) < s.wOuter - 1 && p[1] < s.yPostLar) para = Math.max(para, Math.abs(dx) - s.halfW);
    if (p[2] >= f.zg - 5 && p[2] <= f.zg + 2 && Math.abs(dx) < 4 && p[1] < s.yAnt + 3) ac = true;
    if (p[2] >= f.zg - 5 && p[2] <= f.zg + 6 && Math.abs(dx) < 4 && p[1] > s.yPost - 3 && p[1] <= s.yPostLar) pc = true;
    // fora do esqueleto laríngeo (entre a cricoide e o topo da tiroide): à frente da cartilagem ou por fora das lâminas
    if (p[2] >= f.cricoidBottomZ && p[2] <= f.notchZ && p[1] < s.yPostLar && (p[1] < s.yFront - 1.5 || Math.abs(dx) > s.wOuter + 1.5)) extra++;
  }
  const n = pts.length;
  const bySubsite = [...counts].map(([subsite, c]) => ({ subsite, pct: (100 * c) / n })).sort((a, b) => b.pct - a.pct);
  const lar = (['supraglote', 'glote', 'subglote'] as Subsite[]).map((s) => counts.get(s) ?? 0);
  const hypo = HYPO_SUBSITES.reduce((a, s) => a + (counts.get(s) ?? 0), 0);
  let site: TumorExtent['site'];
  if (hypo > Math.max(...lar)) site = 'hipofaringe';
  else site = (['supraglote', 'glote', 'subglote'] as const)[lar.indexOf(Math.max(...lar))];
  // maior diâmetro (amostra de pares)
  const step = Math.max(1, Math.floor(n / 1500));
  const sample = pts.filter((_, i) => i % step === 0);
  let dmax = 0;
  for (let a = 0; a < sample.length; a++)
    for (let b = a + 1; b < sample.length; b++) {
      const d = Math.hypot(sample[a][0] - sample[b][0], sample[a][1] - sample[b][1], sample[a][2] - sample[b][2]);
      if (d > dmax) dmax = d;
    }
  dmax += vol.spacing[0];
  // distâncias a estruturas
  const minDist = (re: RegExp) => {
    const d = distFromIds(structs, findIds(names, re), vol, 15);
    if (!d) return NaN;
    let m = Infinity;
    for (const i of tIdx) if (d[i] < m) m = d[i];
    return Math.max(0, m - vol.spacing[0]);
  };
  const thyroidCartMm = minDist(/cartilagem tiroide/i);
  const cricoidMm = minDist(/cricoide/i);
  const hyoidMm = minDist(/hioide/i);
  const thyroidGlandMm = minDist(/glândula tiroide|^tiroide$/i);
  // coluna (face anterior por corte)
  let prev = Infinity;
  for (const p of pts) prev = Math.min(prev, sliceAt(f, p[2]).yPrev - p[1]);
  // carótidas: fração dos voxels de superfície (no intervalo z do tumor) a ≤ 2 mm do tumor
  const carotids: TumorExtent['carotids'] = [];
  const tSeed = new Uint8Array(structs.length);
  for (const i of tIdx) tSeed[i] = 1;
  const dT = chamferDistance(tSeed, vol.dims, vol.spacing, 6);
  for (const [id, name] of names) {
    if (!/carótida/i.test(name)) continue;
    let tot = 0, hit = 0;
    const [nx, ny] = vol.dims;
    for (let i = 0; i < structs.length; i++) {
      if (structs[i] !== id) continue;
      const z = voxPos(vol, i)[2];
      if (z < zMin || z > zMax) continue;
      const a = i % nx, b = Math.floor(i / nx) % ny;
      const edge = a === 0 || b === 0 || a === nx - 1 || b === ny - 1 || structs[i - 1] !== id || structs[i + 1] !== id || structs[i - nx] !== id || structs[i + nx] !== id;
      if (!edge) continue;
      tot++;
      if (dT[i] <= 2) hit++;
    }
    if (tot && hit) carotids.push({ name, pct: (100 * hit) / tot });
  }
  return {
    ids: [...tumorIds],
    voxels: n,
    volumeCm3: (n * vmm3) / 1000,
    maxDiameterMm: dmax,
    bySubsite,
    site,
    zMin,
    zMax,
    crossesMidline: left > 0 && right > 0,
    anteriorCommissure: ac,
    posteriorCommissure: pc,
    preEpiglotticMm: preEpi,
    paraglotticMm: para,
    subglotticExtMm: Number.isFinite(larZMin) ? Math.max(0, f.zg - 5 - larZMin) : 0,
    supraglotticExtMm: Number.isFinite(larZMax) ? Math.max(0, larZMax - (f.zg + 2)) : 0,
    thyroidCartMm,
    cricoidMm,
    hyoidMm,
    thyroidGlandMm,
    extralaryngealMm3: extra * vmm3,
    esophagus: eso,
    prevertebralMm: Math.max(0, prev),
    carotids,
    toCricoidBottomMm: zMin - f.cricoidBottomZ,
    toSternalNotchMm: f.sternalNotchZ !== undefined ? zMin - f.sternalNotchZ : undefined,
    toHyoidMm: f.hyoidZ - zMax,
    side: left > 0 && right > 0 && Math.min(left, right) / Math.max(left, right) > 0.25 ? 'bilateral' : right >= left ? 'direito' : 'esquerdo',
  };
}

// ------------------------------------------------------------------ estadiamento T (TNM 8.ª ed.)
export type Mobility = 'normal' | 'reduzida' | 'fixa' | 'desconhecida';

export interface ClinicalInput {
  /** mobilidade da corda vocal (laringe) ou da hemilaringe (hipofaringe) */
  mobility: Mobility;
  /** aritenoide fixa (do lado do tumor) */
  arytenoidFixed: boolean;
  /** radioterapia prévia (cirurgia de resgate) */
  priorRT: boolean;
  /** função pulmonar adequada para laringectomia parcial */
  lungOk: boolean | null;
}

export interface TStage {
  t: string;
  site: string;
  reasons: string[];
  /** critérios que a TAC não mostra com segurança */
  caveats: string[];
}

export const CONTACT = 1.5;

export function stageT(e: TumorExtent, c: ClinicalInput): TStage {
  const cav: string[] = e.supraSubsites || e.cords ? [] : ['Extensão mucosa superficial: confirmar por endoscopia (mapa endoscópico).'];
  const f1 = (x: number) => x.toLocaleString('pt-PT', { maximumFractionDigits: 1 });
  const lar = e.bySubsite.filter((s) => LARYNX_SUBSITES.includes(s.subsite) && (s.pct >= 3 || !!s.endo)).map((s) => s.subsite);
  const hyp = e.bySubsite.filter((s) => HYPO_SUBSITES.includes(s.subsite) && (s.pct >= 3 || !!s.endo)).map((s) => s.subsite);
  const outside = e.bySubsite.filter((s) => !LARYNX_SUBSITES.includes(s.subsite) && !HYPO_SUBSITES.includes(s.subsite) && (s.pct >= 3 || !!s.endo)).map((s) => s.subsite);
  const t4bReasons: string[] = [];
  if (e.prevertebralMm < 2) t4bReasons.push(`tumor a ${f1(e.prevertebralMm)} mm da coluna (possível invasão do espaço pré-vertebral)`);
  for (const k of e.carotids) if (k.pct >= 75) t4bReasons.push(`${k.name}: ${f1(k.pct)} % da circunferência em contacto (> 270°)`);
  const cartInner = e.thyroidCartMm <= CONTACT || e.cricoidMm <= CONTACT;
  const extra = e.extralaryngealMm3 > 50;
  if (cartInner) cav.push('Contacto com cartilagem: a TAC não distingue bem invasão da cortical interna, da completa ou cartilagem não ossificada (a RM ajuda).');
  if (c.mobility === 'desconhecida') cav.push('Mobilidade da corda/hemilaringe não indicada: necessária para distinguir T2/T3.');
  if (t4bReasons.length) return { t: 'T4b', site: e.site, reasons: t4bReasons, caveats: cav };

  if (e.site === 'hipofaringe') {
    const t4a: string[] = [];
    if (e.thyroidCartMm <= CONTACT) t4a.push('contacto com a cartilagem tiroide');
    if (e.cricoidMm <= CONTACT) t4a.push('contacto com a cartilagem cricoide');
    if (e.hyoidMm <= CONTACT) t4a.push('contacto com o osso hioide');
    if (e.thyroidGlandMm <= CONTACT) t4a.push('contacto com a glândula tiroide');
    if (extra) t4a.push(`tecidos moles do compartimento central (${f1(e.extralaryngealMm3 / 1000)} cm³ fora do esqueleto laríngeo)`);
    if (t4a.length) return { t: 'T4a', site: 'hipofaringe', reasons: t4a, caveats: cav };
    const t3: string[] = [];
    if (e.maxDiameterMm > 40) t3.push(`maior diâmetro ${f1(e.maxDiameterMm)} mm (> 4 cm)`);
    if (c.mobility === 'fixa') t3.push('hemilaringe fixa');
    if (e.esophagus) t3.push('extensão ao esófago cervical (mucosa)');
    if (t3.length) return { t: 'T3', site: 'hipofaringe', reasons: t3, caveats: cav };
    const n = hyp.length + lar.length + outside.length;
    if (n > 1 || e.maxDiameterMm > 20) return { t: 'T2', site: 'hipofaringe', reasons: [n > 1 ? `mais de um subsítio/local (${[...hyp, ...lar, ...outside].join(', ')})` : '', e.maxDiameterMm > 20 ? `maior diâmetro ${f1(e.maxDiameterMm)} mm (2–4 cm)` : ''].filter(Boolean), caveats: cav };
    return { t: 'T1', site: 'hipofaringe', reasons: [`um subsítio e ≤ 2 cm (${f1(e.maxDiameterMm)} mm)`], caveats: cav };
  }

  // laringe
  const outerCortex = extra;
  if (outerCortex) return { t: 'T4a', site: e.site, reasons: [`extensão para fora da laringe (${f1(e.extralaryngealMm3 / 1000)} cm³ à frente/por fora das cartilagens)`], caveats: cav };
  if (e.site === 'subglote' && (e.cricoidMm <= CONTACT || e.thyroidCartMm <= CONTACT)) return { t: 'T4a', site: e.site, reasons: ['contacto com cartilagem cricoide/tiroide (subglote: invasão cartilagínea = T4a)'], caveats: cav };
  const t3: string[] = [];
  if (c.mobility === 'fixa') t3.push('corda vocal fixa');
  if (e.paraglotticMm >= 2) t3.push(`espaço paraglótico (${f1(e.paraglotticMm)} mm por fora do lúmen)`);
  if (cartInner) t3.push('contacto com a cartilagem (cortical interna?)');
  if (e.site === 'supraglote') {
    if (e.preEpiglotticMm >= 2) t3.push(`espaço pré-epiglótico (${f1(e.preEpiglotticMm)} mm)`);
    if (hyp.includes('região retrocricoide')) t3.push('região retrocricoide');
  }
  if (t3.length) return { t: 'T3', site: e.site, reasons: t3, caveats: cav };
  if (e.site === 'glote') {
    const ext = lar.filter((s) => s !== 'glote');
    if (ext.length || c.mobility === 'reduzida') return { t: 'T2', site: e.site, reasons: [...ext.map((s) => `extensão à ${s}`), c.mobility === 'reduzida' ? 'mobilidade reduzida' : ''].filter(Boolean), caveats: cav };
    const both = e.cords ? e.cords.length === 2 : e.crossesMidline || e.anteriorCommissure;
    return { t: both ? 'T1b' : 'T1a', site: e.site, reasons: [both ? 'ambas as cordas vocais' + (e.cords ? ' (endoscopia)' : ' / comissura anterior') : 'limitado a uma corda vocal'], caveats: cav };
  }
  if (e.site === 'supraglote') {
    if (lar.length > 1 || hyp.length || outside.length) return { t: 'T2', site: e.site, reasons: [`mais de um subsítio ou região adjacente (${[...lar, ...hyp, ...outside].join(', ')})`], caveats: cav };
    if (e.supraSubsites && e.supraSubsites.length > 1) return { t: 'T2', site: e.site, reasons: [`mais de um subsítio supraglótico na endoscopia (${e.supraSubsites.join(', ')})`], caveats: cav };
    if (e.supraSubsites) return { t: 'T1', site: e.site, reasons: [`um subsítio supraglótico (${e.supraSubsites.join(', ') || 'endoscopia'})`], caveats: cav };
    cav.push('T1 vs T2 na supraglote depende dos subsítios mucosos (epiglote, pregas ariepiglóticas, bandas ventriculares) — confirmar por endoscopia.');
    return { t: 'T1', site: e.site, reasons: ['limitado à supraglote'], caveats: cav };
  }
  // subglote
  if (lar.includes('glote') || c.mobility === 'reduzida') return { t: 'T2', site: e.site, reasons: ['extensão às cordas vocais'], caveats: cav };
  return { t: 'T1', site: e.site, reasons: ['limitado à subglote'], caveats: cav };
}

// ------------------------------------------------------------------ laringectomias
export type ResectionKey = 'cordectomia' | 'supraglotica' | 'chep' | 'chp' | 'hemilaringectomia' | 'total' | 'total-faringe-parcial' | 'faringolaringectomia';

export const RESECTIONS: { key: ResectionKey; name: string; open: boolean }[] = [
  { key: 'cordectomia', name: 'Cordectomia endoscópica (laser/TOS)', open: false },
  { key: 'supraglotica', name: 'Laringectomia supraglótica horizontal', open: true },
  { key: 'chep', name: 'Laringectomia supracricoide com CHEP', open: true },
  { key: 'chp', name: 'Laringectomia supracricoide com CHP', open: true },
  { key: 'hemilaringectomia', name: 'Hemilaringectomia vertical', open: true },
  { key: 'total', name: 'Laringectomia total', open: true },
  { key: 'total-faringe-parcial', name: 'Laringectomia total + faringectomia parcial', open: true },
  { key: 'faringolaringectomia', name: 'Faringolaringectomia total (circunferencial)', open: true },
];

export interface Criterion {
  text: string;
  ok: boolean | null;
}

export interface ResectionOption {
  key: ResectionKey;
  name: string;
  verdict: 'possível' | 'não indicada' | 'a confirmar';
  criteria: Criterion[];
  /** tipo de cordectomia sugerido (Sociedade Europeia de Laringologia) */
  elsType?: string;
}

/** Tipo de cordectomia (ELS) sugerido pela extensão. */
export function cordectomyType(e: TumorExtent): string {
  const parts: string[] = [];
  let base = e.paraglotticMm > 0 ? 'IV' : 'III';
  if (e.anteriorCommissure && e.crossesMidline) base = 'VI';
  else if (e.crossesMidline || e.anteriorCommissure) base = 'Va';
  parts.push(base);
  if (e.posteriorCommissure) parts.push('Vb');
  if (e.subglotticExtMm > 0) parts.push('Vc');
  if (e.supraglotticExtMm > 0) parts.push('Vd');
  return parts.join(' + ');
}

export function resectionOptions(e: TumorExtent, c: ClinicalInput, exposure?: ExposureResult | null): ResectionOption[] {
  const f1 = (x: number) => x.toLocaleString('pt-PT', { maximumFractionDigits: 1 });
  const out: ResectionOption[] = [];
  const has = (s: Subsite) => e.bySubsite.some((b) => b.subsite === s && (b.pct >= 3 || !!b.endo));
  const hypo = HYPO_SUBSITES.some(has);
  const cart = e.thyroidCartMm <= CONTACT || e.cricoidMm <= CONTACT;
  const extra = e.extralaryngealMm3 > 50;
  const mob = (want: Mobility[]): boolean | null => (c.mobility === 'desconhecida' ? null : want.includes(c.mobility));
  const verdict = (cr: Criterion[]): ResectionOption['verdict'] => (cr.some((x) => x.ok === false) ? 'não indicada' : cr.some((x) => x.ok === null) ? 'a confirmar' : 'possível');
  const push = (key: ResectionKey, criteria: Criterion[], extraFields: Partial<ResectionOption> = {}) =>
    out.push({ key, name: RESECTIONS.find((r) => r.key === key)!.name, verdict: verdict(criteria), criteria, ...extraFields });

  push(
    'cordectomia',
    [
      { text: 'Tumor centrado na glote', ok: e.site === 'glote' },
      { text: `Sem extensão subglótica > 10 mm (${f1(e.subglotticExtMm)} mm)`, ok: e.subglotticExtMm <= 10 },
      { text: 'Sem espaço paraglótico profundo / cartilagem', ok: e.paraglotticMm < 4 && !cart },
      { text: 'Sem hipofaringe', ok: !hypo },
      { text: 'Corda vocal não fixa', ok: mob(['normal', 'reduzida']) },
      { text: exposure ? `Exposição transoral ${exposure.rating}` : 'Exposição transoral (avaliar)', ok: exposure ? exposure.rating !== 'difícil' : null },
    ],
    { elsType: cordectomyType(e) },
  );
  push('supraglotica', [
    { text: 'Tumor centrado na supraglote', ok: e.site === 'supraglote' },
    { text: 'Glote, comissura anterior e ventrículo livres', ok: !has('glote') && !e.anteriorCommissure },
    { text: 'Sem contacto com a cartilagem tiroide', ok: !cart },
    { text: 'Aritenoides móveis', ok: c.arytenoidFixed ? false : c.mobility === 'desconhecida' ? null : c.mobility !== 'fixa' },
    { text: 'Ápex do seio piriforme / retrocricoide livres', ok: !has('região retrocricoide') },
    { text: 'Função pulmonar adequada (aspiração)', ok: c.lungOk },
  ]);
  const subOk = e.subglotticExtMm <= 10;
  push('chep', [
    { text: 'Tumor glótico/transglótico ou supraglótico baixo', ok: e.site === 'glote' || e.site === 'supraglote' },
    { text: `Extensão subglótica ≤ 10 mm anterior / 5 mm posterior (${f1(e.subglotticExtMm)} mm)`, ok: subOk && (!e.posteriorCommissure || e.subglotticExtMm <= 5) },
    { text: `Cricoide livre (${f1(e.cricoidMm)} mm)`, ok: e.cricoidMm > 3 },
    { text: 'Pelo menos uma unidade cricoaritenoideia livre', ok: c.arytenoidFixed && e.side === 'bilateral' ? false : e.posteriorCommissure ? null : true },
    { text: 'Espaço pré-epiglótico livre (senão CHP)', ok: e.preEpiglotticMm < 2 },
    { text: 'Sem extensão extralaríngea / cortical externa', ok: !extra },
    { text: 'Função pulmonar adequada', ok: c.lungOk },
  ]);
  push('chp', [
    { text: 'Tumor glótico/supraglótico (inclui pré-epiglótico)', ok: e.site === 'glote' || e.site === 'supraglote' },
    { text: `Extensão subglótica ≤ 10 mm (${f1(e.subglotticExtMm)} mm)`, ok: subOk },
    { text: `Cricoide livre (${f1(e.cricoidMm)} mm)`, ok: e.cricoidMm > 3 },
    { text: `Osso hioide livre (${f1(e.hyoidMm)} mm)`, ok: e.hyoidMm > 3 },
    { text: 'Pelo menos uma unidade cricoaritenoideia livre', ok: c.arytenoidFixed && e.side === 'bilateral' ? false : e.posteriorCommissure ? null : true },
    { text: 'Sem extensão extralaríngea / base da língua', ok: !extra && !has('orofaringe / base da língua') },
    { text: 'Função pulmonar adequada', ok: c.lungOk },
  ]);
  push('hemilaringectomia', [
    { text: 'Tumor glótico unilateral', ok: e.site === 'glote' && e.side !== 'bilateral' },
    { text: 'Comissura anterior pouco envolvida', ok: !e.crossesMidline },
    { text: `Extensão subglótica ≤ 5 mm (${f1(e.subglotticExtMm)} mm)`, ok: e.subglotticExtMm <= 5 },
    { text: 'Sem cartilagem / espaço paraglótico extenso', ok: !cart && e.paraglotticMm < 4 },
    { text: 'Aritenoide móvel', ok: c.arytenoidFixed ? false : mob(['normal', 'reduzida']) },
  ]);
  push('total', [
    { text: 'Tumor endolaríngeo (ou hipofaringe com pouca mucosa faríngea envolvida)', ok: true },
    { text: 'Indicada se T4a, cartilagem invadida, resgate ou sem critérios para cirurgia parcial', ok: true },
    { text: 'Sem T4b (coluna, carótida)', ok: e.prevertebralMm >= 2 && !e.carotids.some((k) => k.pct >= 75) },
  ]);
  push('total-faringe-parcial', [
    { text: 'Envolvimento da hipofaringe (seio piriforme/parede)', ok: hypo },
    { text: 'Não circunferencial (parede posterior + ambos os lados livres)', ok: !(has('parede posterior da hipofaringe') && e.side === 'bilateral') },
    { text: 'Sem T4b', ok: e.prevertebralMm >= 2 && !e.carotids.some((k) => k.pct >= 75) },
  ]);
  push('faringolaringectomia', [
    { text: 'Hipofaringe extensa / retrocricoide / circunferencial', ok: has('região retrocricoide') || (has('parede posterior da hipofaringe') && e.side === 'bilateral') || e.esophagus },
    { text: 'Sem T4b', ok: e.prevertebralMm >= 2 && !e.carotids.some((k) => k.pct >= 75) },
  ]);
  return out;
}

/** Máscara (no volume) da peça de ressecção de um modelo de laringectomia. */
export function resectionMask(inp: Pick<LarynxInput, 'vol' | 'labels'>, f: LarynxFrame, key: ResectionKey, side: 'direito' | 'esquerdo', e?: TumorExtent | null): Uint8Array {
  const { vol, labels } = inp;
  const [nx, ny, nz] = vol.dims, sp = vol.spacing, o = vol.origin;
  const mask = new Uint8Array(nx * ny * nz);
  const sgn = side === 'direito' ? -1 : 1; // x+ = esquerda
  const zg = f.zg;
  type Rule = { z0: number; z1: number; test: (dx: number, y: number, s: LarynxSlice) => boolean };
  const inLarynx = (dx: number, y: number, s: LarynxSlice, pad = 1) => Math.abs(dx) <= s.wOuter + pad && y >= s.yFront - pad - 1 && y <= s.yPostLar;
  const rules: Rule[] = [];
  const subExt = e ? Math.min(15, e.subglotticExtMm + 5) : 0;
  switch (key) {
    case 'cordectomia': {
      const t = e ? cordectomyType(e) : 'III';
      const both = /VI|Va/.test(t);
      rules.push({
        z0: zg - 5 - (/Vc/.test(t) ? subExt : 0),
        z1: zg + 2 + (/Vd/.test(t) ? 6 : 0),
        test: (dx, y, s) => {
          const ipsi = sgn * dx >= -1;
          const lat = /IV/.test(t) ? s.wOuter - 2.5 : s.halfW + 3;
          const okSide = ipsi ? sgn * dx <= lat : both && Math.abs(dx) <= (t.includes('VI') ? lat : 4);
          return okSide && y >= s.yAnt - 3 && y <= (/Vb/.test(t) ? s.yPostLar : s.yPost - 2);
        },
      });
      break;
    }
    case 'supraglotica':
      rules.push({ z0: zg + 3, z1: f.hyoidZ + 6, test: (dx, y, s) => Math.abs(dx) <= s.wOuter + 1 && y >= s.yFront - 3 && y <= s.yPost - 4 });
      break;
    case 'chep':
    case 'chp':
      rules.push({
        z0: f.cricoidTopAntZ + 1,
        z1: key === 'chep' ? zg + 12 : f.hyoidZ - 3,
        // poupa a aritenoide do lado contrário ao tumor
        test: (dx, y, s) => inLarynx(dx, y, s) && (sgn * dx >= 0 || y <= s.yPost - 5),
      });
      break;
    case 'hemilaringectomia':
      rules.push({ z0: f.cricoidTopAntZ + 1, z1: f.notchZ, test: (dx, y, s) => sgn * dx >= -2 && sgn * dx <= s.wOuter + 1 && y >= s.yFront - 2 && y <= s.yPost });
      break;
    case 'total':
    case 'total-faringe-parcial':
    case 'faringolaringectomia': {
      const zLow = key === 'faringolaringectomia' ? Math.min(f.cricoidBottomZ - 8, (e?.zMin ?? f.cricoidBottomZ) - 15) : f.cricoidBottomZ - 8;
      rules.push({ z0: zLow, z1: f.hyoidZ + 6, test: (dx, y, s) => Math.abs(dx) <= s.wOuter + 2 && y >= s.yFront - 3 && y <= s.yPostLar + 1 });
      if (key === 'total-faringe-parcial') rules.push({ z0: zLow, z1: f.hyoidZ + 6, test: (dx, y, s) => sgn * dx >= -2 && sgn * dx <= s.wOuter + 4 && y > s.yPostLar && y <= s.yPrev - 3 });
      if (key === 'faringolaringectomia') rules.push({ z0: zLow, z1: f.hyoidZ + 6, test: (dx, y, s) => Math.abs(dx) <= s.wOuter + 4 && y > s.yPostLar - 1 && y <= s.yPrev - 2.5 });
      break;
    }
  }
  for (const r of rules) {
    const k0 = Math.max(0, Math.floor((r.z0 - o[2]) / sp[2])), k1 = Math.min(nz - 1, Math.ceil((r.z1 - o[2]) / sp[2]));
    for (let k = k0; k <= k1; k++) {
      const z = o[2] + k * sp[2];
      const s = sliceAt(f, z);
      const xr = s.wOuter + 6;
      const ia = Math.max(0, Math.floor((f.midX - xr - o[0]) / sp[0])), ib = Math.min(nx - 1, Math.ceil((f.midX + xr - o[0]) / sp[0]));
      const ja = Math.max(0, Math.floor((s.yFront - 6 - o[1]) / sp[1])), jb = Math.min(ny - 1, Math.ceil((s.yPrev - o[1]) / sp[1]));
      for (let j = ja; j <= jb; j++) {
        const y = o[1] + j * sp[1];
        for (let i = ia; i <= ib; i++) {
          const id = i + nx * (j + ny * k);
          if (labels[id] === LABEL_NONE) continue;
          if (r.test(o[0] + i * sp[0] - f.midX, y, s)) mask[id] = 1;
        }
      }
    }
  }
  return mask;
}

/** Aplica a peça (remove tecido; o ar do lúmen passa a "fora do corpo"), preservando o que for pedido. */
export function applyResection(labels: Uint8Array, mask: Uint8Array, protect?: Uint8Array | null): Diff {
  const idx: number[] = [], bef: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const l = labels[i];
    if (l === LABEL_NONE || (protect && protect[i])) continue;
    idx.push(i);
    bef.push(l);
    labels[i] = LABEL_NONE;
  }
  return { indices: Int32Array.from(idx), before: Uint8Array.from(bef), after: new Uint8Array(idx.length) };
}

/** Margem estimada: distância mínima do tumor ao tecido que fica (mm); 0 se o tumor não está todo na peça. */
export function resectionMargin(inp: Pick<LarynxInput, 'vol' | 'labels' | 'structs'>, mask: Uint8Array, tumorIds: Set<number>): { marginMm: number; covered: number } {
  const { vol, labels, structs } = inp;
  if (!structs) return { marginMm: NaN, covered: 0 };
  const seed = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) if (!mask[i] && labels[i] !== LABEL_NONE && labels[i] !== LABEL_AIR) seed[i] = 1;
  const d = chamferDistance(seed, vol.dims, vol.spacing, 25);
  let m = Infinity, n = 0, inside = 0;
  for (let i = 0; i < structs.length; i++) {
    if (!tumorIds.has(structs[i])) continue;
    n++;
    if (mask[i]) inside++;
    else m = 0;
    if (d[i] < m) m = d[i];
  }
  if (!n) return { marginMm: NaN, covered: 0 };
  return { marginMm: m === Infinity ? 25 : Math.max(0, m - vol.spacing[0] / 2), covered: (100 * inside) / n };
}

// ------------------------------------------------------------------ defeito faríngeo
export interface PharynxDefect {
  /** mucosa faríngea que fica, no ponto mais estreito (mm, relaxada) */
  remainingMm: number;
  remainingAtZ: number;
  circumferential: boolean;
  /** comprimento craniocaudal do defeito faríngeo (mm) */
  lengthMm: number;
  belowThoracicInlet: boolean;
  recommendation: string;
  options: string[];
}

/**
 * Estima a mucosa faríngea que fica após a peça: a hipofaringe de cada corte é aproximada por uma
 * elipse (anterior: até ao lúmen laríngeo; posterior: até à coluna; lateral: até às lâminas) e
 * conta-se o arco que não está na peça.
 */
export function pharynxDefect(vol: Grid, f: LarynxFrame, mask: Uint8Array, priorRT: boolean): PharynxDefect {
  const [nx, ny, nz] = vol.dims, sp = vol.spacing, o = vol.origin;
  const inMask = (x: number, y: number, z: number) => {
    const i = Math.round((x - o[0]) / sp[0]), j = Math.round((y - o[1]) / sp[1]), k = Math.round((z - o[2]) / sp[2]);
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return false;
    // tolerância de 1 voxel (a peça pode ter falhas no ar)
    for (const [a, b] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ii = i + a, jj = j + b;
      if (ii >= 0 && jj >= 0 && ii < nx && jj < ny && mask[ii + nx * (jj + ny * k)]) return true;
    }
    return false;
  };
  let minRem = Infinity, minZ = f.zg, zTopDef = -Infinity, zBotDef = Infinity;
  for (const s of f.slices) {
    if (s.z < f.cricoidBottomZ - 25 || s.z > f.hyoidZ + 5) continue;
    const a = Math.max(8, s.wOuter - 1), bPost = Math.max(3, s.yPrev - 2 - s.yPostLar), bAnt = Math.max(3, s.yPostLar - s.yAnt);
    const N = 96;
    let total = 0, rem = 0, any = false, prev: [number, number] | null = null, prevIn = false;
    for (let t = 0; t <= N; t++) {
      const th = (2 * Math.PI * t) / N;
      const x = f.midX + a * Math.sin(th), yo = Math.cos(th);
      const y = s.yPostLar + (yo >= 0 ? bPost : bAnt) * yo;
      const inside = inMask(x, y, s.z);
      if (inside) any = true;
      if (prev) {
        const L = Math.hypot(x - prev[0], y - prev[1]);
        total += L;
        if (!inside && !prevIn) rem += L;
      }
      prev = [x, y];
      prevIn = inside;
    }
    if (!any) continue;
    zTopDef = Math.max(zTopDef, s.z);
    zBotDef = Math.min(zBotDef, s.z);
    if (rem < minRem) {
      minRem = rem;
      minZ = s.z;
    }
  }
  if (!Number.isFinite(minRem)) minRem = 0;
  const circumferential = minRem < 5;
  const lengthMm = Number.isFinite(zTopDef) ? zTopDef - zBotDef : 0;
  const below = f.sternalNotchZ !== undefined && zBotDef < f.sternalNotchZ;
  let recommendation: string;
  const options: string[] = [];
  if (circumferential) {
    recommendation = below ? 'Defeito circunferencial que desce abaixo da fúrcula: transposição gástrica (gastric pull-up).' : 'Defeito circunferencial: reconstrução tubular.';
    options.push('Retalho livre anterolateral da coxa (ALT) tubulado', 'Retalho livre radial do antebraço tubulado', 'Jejuno livre', below ? 'Transposição gástrica' : 'Supraclavicular tubulado (se vasos recetores indisponíveis)');
  } else if (minRem < 25) {
    recommendation = 'Mucosa insuficiente para encerramento primário: retalho em remendo (patch).';
    options.push('Retalho livre ALT ou radial em remendo', 'Peitoral maior (miocutâneo)', 'Supraclavicular');
  } else if (minRem < 40 || priorRT) {
    recommendation = priorRT
      ? 'Encerramento primário possível; após radioterapia, considerar retalho de reforço (onlay) para reduzir a fístula.'
      : 'Encerramento primário possível mas com risco de estenose: ponderar retalho em remendo.';
    options.push('Encerramento primário (T/vertical)', 'Peitoral maior em onlay', 'Supraclavicular / ALT em remendo');
  } else {
    recommendation = 'Mucosa suficiente para encerramento primário.';
    options.push('Encerramento primário (T ou vertical)', priorRT ? 'Peitoral maior em onlay (reforço após RT)' : '');
  }
  return { remainingMm: minRem, remainingAtZ: minZ, circumferential, lengthMm, belowThoracicInlet: below, recommendation, options: options.filter(Boolean) };
}

// ------------------------------------------------------------------ margem inferior, extensões, esvaziamento
export interface ExtensionAdvice {
  lines: string[];
  thyroidectomy: string | null;
  trachealRings: number;
  neckLevels: string;
}

export function extensionAdvice(e: TumorExtent, f: LarynxFrame, t: TStage): ExtensionAdvice {
  const f0 = (x: number) => x.toLocaleString('pt-PT', { maximumFractionDigits: 0 });
  const lines: string[] = [];
  const below = -e.toCricoidBottomMm;
  lines.push(e.toCricoidBottomMm >= 0 ? `Margem inferior do tumor ${f0(e.toCricoidBottomMm)} mm acima do bordo inferior da cricoide.` : `Tumor desce ${f0(below)} mm abaixo da cricoide (traqueia/esófago).`);
  lines.push(`Extensão subglótica: ${f0(e.subglotticExtMm)} mm abaixo da glote.`);
  if (e.toSternalNotchMm !== undefined) lines.push(`Distância à fúrcula esternal (entrada torácica): ${f0(e.toSternalNotchMm)} mm.`);
  lines.push(`Limite superior a ${f0(e.toHyoidMm)} mm ${e.toHyoidMm >= 0 ? 'abaixo' : 'acima'} do hioide (valécula/base da língua).`);
  const rings = below > 0 ? Math.ceil(below / 4) : 0;
  if (rings) lines.push(`≈ ${rings} anel(éis) traqueal(ais) envolvidos: incluir na peça e baixar o traqueostoma.`);
  let thyroidectomy: string | null = null;
  const hypoApex = e.bySubsite.some((s) => (s.subsite === 'região retrocricoide' || s.subsite.startsWith('seio piriforme')) && (s.pct >= 3 || !!s.endo)) && e.zMin < f.cricoidTopAntZ + 5;
  if (e.subglotticExtMm >= 10 || e.site === 'subglote' || hypoApex || e.thyroidGlandMm <= 1.5 || /T4a/.test(t.t))
    thyroidectomy = `Hemitiroidectomia/istmectomia ${e.side === 'bilateral' ? 'ou tiroidectomia total' : `do lado ${e.side}`} em bloco (${[e.subglotticExtMm >= 10 ? 'extensão subglótica ≥ 10 mm' : '', e.site === 'subglote' ? 'subglote' : '', hypoApex ? 'ápex piriforme/retrocricoide' : '', e.thyroidGlandMm <= 1.5 ? 'contacto com a tiroide' : '', /T4a/.test(t.t) ? 'T4a' : ''].filter(Boolean).join(', ')}).`;
  let neckLevels: string;
  const bilat = e.crossesMidline || e.side === 'bilateral';
  if (e.site === 'glote') neckLevels = /T1|T2/.test(t.t) ? 'cN0: sem esvaziamento eletivo por rotina (T1–T2 glótico)' : `II–IV ${bilat ? 'bilateral' : 'ipsilateral'}${e.subglotticExtMm > 0 ? ' + VI' : ''}`;
  else if (e.site === 'supraglote') neckLevels = 'II–IV bilateral';
  else if (e.site === 'subglote') neckLevels = 'II–IV + VI bilateral (paratraqueal)';
  else neckLevels = `II–IV bilateral${hypoApex || e.esophagus ? ' + VI (paratraqueal/recorrencial)' : ''}`;
  return { lines, thyroidectomy, trachealRings: rings, neckLevels };
}

// ------------------------------------------------------------------ traqueostoma e prótese fonatória
export interface StomaResult {
  z: number;
  transverseMm: number;
  apMm: number;
  skinToTracheaMm: number;
  teWallMm: number | null;
  teMethod: string;
  prosthesisMm: number | null;
  notes: string[];
}

export const PROSTHESIS_SIZES = [4, 4.5, 6, 8, 10, 12.5, 15];

export function stomaPlan(inp: LarynxInput, f: LarynxFrame, cutBelowCricoidMm = 8): StomaResult {
  const { vol, labels, structs, names } = inp;
  const [nx, ny] = vol.dims, sp = vol.spacing, o = vol.origin;
  const notes: string[] = [];
  const z = f.cricoidBottomZ - cutBelowCricoidMm;
  const s = sliceAt(f, z);
  const k = Math.round((z - o[2]) / sp[2]);
  const iMid = Math.round((f.midX - o[0]) / sp[0]);
  // dimensões do lúmen traqueal neste corte
  let xa = Infinity, xb = -Infinity;
  for (let j = Math.round((s.yAnt - 2 - o[1]) / sp[1]); j <= Math.round((s.yPost + 2 - o[1]) / sp[1]); j++)
    for (let i = Math.max(0, iMid - Math.round(20 / sp[0])); i <= Math.min(nx - 1, iMid + Math.round(20 / sp[0])); i++)
      if (j >= 0 && j < ny && labels[i + nx * (j + ny * k)] === LABEL_AIR) {
        const x = o[0] + i * sp[0];
        xa = Math.min(xa, x);
        xb = Math.max(xb, x);
      }
  const transverseMm = Number.isFinite(xa) ? xb - xa + sp[0] : 2 * s.halfW;
  const apMm = s.yPost - s.yAnt + sp[1];
  // pele → traqueia na linha média
  let skinY = NaN;
  for (let j = 0; j < ny; j++)
    if (labels[iMid + nx * (j + ny * k)] !== LABEL_NONE) {
      skinY = o[1] + j * sp[1];
      break;
    }
  const skinToTracheaMm = Number.isFinite(skinY) ? s.yAnt - skinY : NaN;
  // parede traqueoesofágica ≈ 10 mm abaixo (local habitual da punção)
  const zp = z - 10;
  const sp2 = sliceAt(f, zp);
  const kp = Math.round((zp - o[2]) / sp[2]);
  let teWallMm: number | null = null, teMethod = '';
  let eAir = NaN;
  for (let j = Math.round((sp2.yPost + 1.5 - o[1]) / sp[1]); j < Math.min(ny, Math.round((sp2.yPrev - o[1]) / sp[1])); j++)
    if (labels[iMid + nx * (j + ny * kp)] === LABEL_AIR) {
      eAir = o[1] + j * sp[1];
      break;
    }
  if (Number.isFinite(eAir)) {
    teWallMm = eAir - sp2.yPost - sp[1];
    teMethod = 'do lúmen traqueal ao ar do esófago';
  } else if (structs) {
    const ids = findIds(names, /esófago/i);
    if (ids.size) {
      const ys: number[] = [];
      for (let j = 0; j < ny; j++) {
        const id = iMid + nx * (j + ny * kp);
        if (ids.has(structs[id])) ys.push(o[1] + j * sp[1]);
      }
      if (ys.length) {
        teWallMm = mean(ys) - sp2.yPost;
        teMethod = 'do lúmen traqueal ao centro do esófago (colapsado)';
      }
    }
  }
  if (teWallMm === null) {
    teWallMm = Math.max(3, (sp2.yPrev - sp2.yPost) / 2 - 2);
    teMethod = 'estimada (sem esófago visível): metade da distância traqueia–coluna';
    notes.push('Esófago não identificado: a espessura da parede traqueoesofágica é uma estimativa grosseira.');
  }
  // punção primária: há edema — escolher o tamanho imediatamente acima (+2 mm)
  const want = teWallMm + 2;
  const prosthesisMm = PROSTHESIS_SIZES.find((x) => x >= want) ?? PROSTHESIS_SIZES[PROSTHESIS_SIZES.length - 1];
  if (transverseMm < 14) notes.push('Traqueia estreita: risco de microstoma — considerar estoma em bisel/plastia.');
  if (skinToTracheaMm > 30) notes.push('Traqueia profunda (> 3 cm da pele): pode precisar de exérese de gordura/músculo ou retalhos locais para um estoma sem tensão.');
  return { z, transverseMm, apMm, skinToTracheaMm, teWallMm, teMethod, prosthesisMm, notes };
}

// ------------------------------------------------------------------ exposição transoral e endoscopia virtual
export interface ExposureResult {
  incisor: Vec3 | null;
  anteriorCommissure: Vec3;
  distanceMm: number;
  /** ângulo entre a linha de vista e o eixo da traqueia (graus) */
  axisAngleDeg: number;
  /** folga mínima entre a linha de vista e osso (mm; < 0 = atravessa osso) */
  clearanceMm: number;
  obstacle: string | null;
  points: number;
  rating: 'favorável' | 'intermédia' | 'difícil';
  reasons: string[];
}

export function exposure(inp: LarynxInput, f: LarynxFrame, opts: { thyromentalMm?: number; hyomentalMm?: number; anteriorCommissure?: boolean } = {}): ExposureResult {
  const { vol, labels, structs, names } = inp;
  const [nx, ny, nz] = vol.dims, sp = vol.spacing, o = vol.origin;
  const s = sliceAt(f, f.zg);
  const AC: Vec3 = [f.midX, s.yAnt + 1, f.zg];
  // incisivos superiores: voxels muito densos (esmalte) junto à linha média, acima do hioide
  const teeth: Vec3[] = [];
  const kLo = Math.max(0, Math.floor((f.hyoidZ + 15 - o[2]) / sp[2])), kHi = Math.min(nz - 1, Math.ceil((f.hyoidZ + 100 - o[2]) / sp[2]));
  for (let k = kLo; k <= kHi; k++)
    for (let j = 0; j < ny; j++)
      for (let i = Math.max(0, Math.round((f.midX - 12 - o[0]) / sp[0])); i <= Math.min(nx - 1, Math.round((f.midX + 12 - o[0]) / sp[0])); i++) {
        const id = i + nx * (j + ny * k);
        if (vol.data[id] >= 2000) teeth.push([o[0] + i * sp[0], o[1] + j * sp[1], o[2] + k * sp[2]]);
      }
  let incisor: Vec3 | null = null;
  if (teeth.length) {
    const yMin = Math.min(...teeth.map((p) => p[1]));
    // em oclusão normal os incisivos superiores são os mais anteriores (overjet): bordo incisal = o ponto
    // mais baixo da face mais anterior da arcada
    const front = teeth.filter((p) => p[1] <= yMin + 1.5);
    const edge = front.reduce((a, p) => (p[2] < a[2] ? p : a));
    incisor = [f.midX, edge[1], edge[2]];
  }
  const reasons: string[] = [];
  let points = 0;
  const ref: Vec3 = incisor ?? [f.midX, s.yAnt - 55, f.hyoidZ + 45];
  if (!incisor) reasons.push('Dentes não encontrados (desdentado?): sem obstáculo dentário; linha a partir da arcada estimada.');
  const v: Vec3 = [AC[0] - ref[0], AC[1] - ref[1], AC[2] - ref[2]];
  const L = Math.hypot(...v);
  const u: Vec3 = [v[0] / L, v[1] / L, v[2] / L];
  // eixo traqueal: do lúmen 10 mm abaixo da glote a 35 mm abaixo
  const a = sliceAt(f, f.zg - 10), b = sliceAt(f, f.zg - 35);
  const ax: Vec3 = [0, a.cy - b.cy, 25];
  const axL = Math.hypot(...ax);
  const axisAngleDeg = (Math.acos(Math.abs((u[1] * ax[1] + u[2] * ax[2]) / axL)) * 180) / Math.PI;
  // folga até ao osso posterior (coluna cervical, osteófitos). A mandíbula, os dentes inferiores e o hioide
  // não contam: a TAC é feita de boca fechada e a abertura da boca e a lâmina deslocam-nos para a frente.
  const bone = new Uint8Array(labels.length);
  const skip = findIds(names, /cartilagem|hioide|mand[ií]bula/i);
  const jCut = Math.round((AC[1] - 5 - o[1]) / sp[1]);
  for (let i = 0; i < labels.length; i++)
    if (labels[i] === LABEL_BONE && !(structs && skip.has(structs[i])) && Math.floor(i / nx) % ny > jCut) bone[i] = 1;
  const d = chamferDistance(bone, vol.dims, sp, 25);
  let clearance = Infinity, obstacle: string | null = null;
  for (let t = 8; t <= L - 6; t += 0.5) {
    const p: Vec3 = [ref[0] + u[0] * t, ref[1] + u[1] * t, ref[2] + u[2] * t];
    const i = Math.round((p[0] - o[0]) / sp[0]), j = Math.round((p[1] - o[1]) / sp[1]), k = Math.round((p[2] - o[2]) / sp[2]);
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
    const id = i + nx * (j + ny * k);
    const c = bone[id] ? -1 : d[id];
    if (c < clearance) {
      clearance = c;
      if (bone[id] || c < 3) {
        const st = structs?.[id];
        obstacle = st ? (names.get(st) ?? 'osso') : 'osso';
      }
    }
  }
  if (!Number.isFinite(clearance)) clearance = 25;
  if (clearance < 0) {
    points += 2;
    reasons.push(`A linha de vista incisivos → comissura anterior atravessa osso posterior (${obstacle ?? 'osso'}): coluna/osteófitos.`);
  } else if (clearance < 5) {
    points += 1;
    reasons.push(`Folga de só ${clearance.toFixed(1)} mm até ao osso (${obstacle ?? 'osso'}).`);
  }
  if (axisAngleDeg > 45) {
    points += 1;
    reasons.push(`Linha de vista a ${axisAngleDeg.toFixed(0)}° do eixo traqueal (laringe anterior).`);
  }
  if (opts.thyromentalMm !== undefined && opts.thyromentalMm < 60) {
    points += 1;
    reasons.push(`Distância tiromentoniana ${opts.thyromentalMm.toFixed(0)} mm (< 6 cm).`);
  }
  if (opts.hyomentalMm !== undefined && opts.hyomentalMm < 40) {
    points += 1;
    reasons.push(`Distância hiomentoniana ${opts.hyomentalMm.toFixed(0)} mm (< 4 cm).`);
  }
  if (opts.anteriorCommissure) {
    points += 1;
    reasons.push('Tumor na comissura anterior (exposição mais exigente).');
  }
  const rating: ExposureResult['rating'] = points === 0 ? 'favorável' : points <= 2 ? 'intermédia' : 'difícil';
  return { incisor, anteriorCommissure: AC, distanceMm: L, axisAngleDeg, clearanceMm: clearance, obstacle, points, rating, reasons };
}

/** Percurso da endoscopia virtual: da orofaringe à traqueia, pelo centro do lúmen (como um laringoscópio). */
export function endoscopePath(f: LarynxFrame): Vec3[] {
  const pts: Vec3[] = [];
  const top = f.slices.filter((s) => s.z <= f.hyoidZ + 28).reverse(); // de cima para baixo
  for (const s of top) if (s.z >= f.cricoidBottomZ - 35) pts.push([f.midX, (s.yAnt + s.yPost) / 2, s.z]);
  // suaviza
  for (let it = 0; it < 3; it++)
    for (let i = 1; i < pts.length - 1; i++) for (let a = 1; a < 3; a++) pts[i][a] = (pts[i - 1][a] + 2 * pts[i][a] + pts[i + 1][a]) / 4;
  return pts;
}

/**
 * Ajusta o trajeto ao centro do ar de cada corte (o tumor pode ocupar o centro geométrico do lúmen):
 * centróide do ar a ≤ 14 mm do ponto, e suavização.
 */
export function centerPathInAir(inp: Pick<LarynxInput, 'vol' | 'labels'>, f: LarynxFrame, pts: Vec3[]): Vec3[] {
  const { vol, labels } = inp;
  const [nx, ny, nz] = vol.dims, sp = vol.spacing, o = vol.origin;
  const R = 14;
  const out = pts.map((p): Vec3 => {
    const k = Math.round((p[2] - o[2]) / sp[2]);
    if (k < 0 || k >= nz) return [...p] as Vec3;
    const s = sliceAt(f, p[2]);
    let n = 0, sx = 0, sy = 0;
    const i0 = Math.max(0, Math.floor((p[0] - R - o[0]) / sp[0])), i1 = Math.min(nx - 1, Math.ceil((p[0] + R - o[0]) / sp[0]));
    const j0 = Math.max(0, Math.floor((p[1] - R - o[1]) / sp[1])), j1 = Math.min(ny - 1, Math.ceil((Math.min(p[1] + R, s.yPrev) - o[1]) / sp[1]));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        if (labels[i + nx * (j + ny * k)] !== LABEL_AIR) continue;
        const x = o[0] + i * sp[0], y = o[1] + j * sp[1];
        if ((x - p[0]) ** 2 + (y - p[1]) ** 2 > R * R) continue;
        n++;
        sx += x;
        sy += y;
      }
    return n >= 3 ? [sx / n, sy / n, p[2]] : ([...p] as Vec3);
  });
  for (let it = 0; it < 4; it++)
    for (let i = 1; i < out.length - 1; i++) for (let a = 0; a < 2; a++) out[i][a] = (out[i - 1][a] + 2 * out[i][a] + out[i + 1][a]) / 4;
  return out;
}

/** Máscara do ar da boca à traqueia (parede para a endoscopia virtual). */
export function lumenMask(inp: Pick<LarynxInput, 'vol' | 'labels'>, f: LarynxFrame, top: number): Uint8Array {
  const { vol, labels } = inp;
  const [nx, ny, nz] = vol.dims, sp = vol.spacing, o = vol.origin;
  const m = new Uint8Array(labels.length);
  const k0 = Math.max(0, Math.floor((f.cricoidBottomZ - 40 - o[2]) / sp[2])), k1 = Math.min(nz - 1, Math.ceil((top + 10 - o[2]) / sp[2]));
  const i0 = Math.max(0, Math.floor((f.midX - 30 - o[0]) / sp[0])), i1 = Math.min(nx - 1, Math.ceil((f.midX + 30 - o[0]) / sp[0]));
  for (let k = k0; k <= k1; k++) {
    const s = sliceAt(f, o[2] + k * sp[2]);
    const jb = Math.min(ny - 1, Math.ceil((s.yPrev + 2 - o[1]) / sp[1]));
    for (let j = 0; j <= jb; j++)
      for (let i = i0; i <= i1; i++) {
        const id = i + nx * (j + ny * k);
        if (labels[id] === LABEL_AIR) m[id] = 1;
      }
  }
  return m;
}
