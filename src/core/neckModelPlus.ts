/**
 * Extensões do modelo anatómico do pescoço («Modelo»):
 *  - estruturas em risco no plano (cruzamento das ressecções/esvaziamentos simulados com o modelo, com incerteza);
 *  - níveis ganglionares I–VII a partir do modelo (quando a IA não segmentou tudo);
 *  - espaços fasciais (carotídeo, visceral, retrofaríngeo, pré-vertebral, parafaríngeo) e extensão do tumor;
 *  - registo de exatidão (erro real vs incerteza prevista) e calibração local da incerteza.
 * Nada aqui altera o volume de etiquetas.
 */
import type { Diff } from './edits';
import { LABEL_AIR, LABEL_BONE, LABEL_NONE } from './labels';
import { PointIndex, boundary, posOf, trackTrachea, type Lumen2D } from './hnCommon';
import { neckLevels } from './oncology';
import { surfaceNets, type MeshData } from './surfaceNets';
import type { Vec3, Volume } from './volume';
import { modelStructureVoxels, type Kind, type ModelStructure, type NeckModel, type Source } from './neckAtlas';

type Geo = Pick<Volume, 'dims' | 'spacing' | 'origin'>;
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const idxOf = (g: Geo, p: Vec3) => {
  const i = Math.round((p[0] - g.origin[0]) / g.spacing[0]), j = Math.round((p[1] - g.origin[1]) / g.spacing[1]), k = Math.round((p[2] - g.origin[2]) / g.spacing[2]);
  return i < 0 || j < 0 || k < 0 || i >= g.dims[0] || j >= g.dims[1] || k >= g.dims[2] ? -1 : i + g.dims[0] * (j + g.dims[1] * k);
};

/** Φ(x) (distribuição normal), aproximação de Abramowitz–Stegun 7.1.26. */
export function normalCdf(x: number): number {
  const z = Math.abs(x) / Math.SQRT2, t = 1 / (1 + 0.3275911 * z);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/** Pontos de amostragem de uma estrutura (linha de 2 em 2 mm com raio; ou vértices da malha). */
export function samplesOf(st: ModelStructure): { p: Vec3; r: number }[] {
  if (st.mesh) {
    const P = st.mesh.positions, n = P.length / 3, step = Math.max(1, Math.floor(n / 400));
    const out: { p: Vec3; r: number }[] = [];
    for (let i = 0; i < n; i += step) out.push({ p: [P[3 * i], P[3 * i + 1], P[3 * i + 2]], r: 0 });
    if (st.pts?.[0]) out.push({ p: st.pts[0], r: 0 });
    return out;
  }
  const pts = st.pts ?? [];
  const out: { p: Vec3; r: number }[] = [];
  for (let i = 0; i < pts.length; i++) {
    const r = st.r?.[i] ?? 1;
    out.push({ p: pts[i], r });
    if (i + 1 < pts.length) {
      const L = dist(pts[i], pts[i + 1]), n = Math.floor(L / 2);
      for (let q = 1; q < n; q++) {
        const t = q / n;
        out.push({ p: [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t, pts[i][2] + (pts[i + 1][2] - pts[i][2]) * t], r });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- estruturas em risco
/** Voxels removidos pelo plano (estado final das alterações ativas): antes tecido, depois vazio. */
export function removedMask(n: number, diffs: Diff[]): Uint8Array {
  const m = new Uint8Array(n);
  for (const d of diffs)
    for (let q = 0; q < d.indices.length; q++) {
      const i = d.indices[q];
      if (d.after[q] === LABEL_NONE && d.before[q] !== LABEL_NONE) m[i] = 1;
      else if (d.after[q] !== LABEL_NONE) m[i] = 0;
    }
  return m;
}

export interface RiskRow {
  id: string;
  name: string;
  kind: Kind;
  critical: boolean;
  source: Source;
  sigmaMm: number;
  /** distância com sinal à fronteira do campo (negativa = dentro), mm */
  signedMm: number;
  /** fração da estrutura dentro do campo */
  insideFrac: number;
  /** fração considerada ressecada: eixo dentro do campo (tubos/pontos) ou superfície dentro/no limite do campo (malhas) */
  removedFrac: number;
  /** probabilidade aproximada de a estrutura real estar no campo (incerteza gaussiana) */
  pInField: number;
  status: 'no campo' | 'junto' | 'afastada';
}

/**
 * Cruza o campo operatório (voxels removidos) com as estruturas do modelo. Para cada estrutura: distância com
 * sinal à fronteira do campo (descontando o raio), fração dentro, e P(no campo) ≈ Φ(−d/σ).
 */
export function structuresAtRisk(model: Pick<NeckModel, 'structures'>, g: Geo, removed: Uint8Array, marginMm = 5, maxMm = 30): RiskRow[] {
  const vox: number[] = [];
  for (let i = 0; i < removed.length; i++) if (removed[i]) vox.push(i);
  if (!vox.length) return [];
  const bIdx = new PointIndex(boundary(g as Volume, vox).map((i) => posOf(g, i)), 6);
  const rows: RiskRow[] = [];
  // fração do volume da estrutura (rasterizada) que cai no campo; só para as que tocam o campo
  const volRemoved = (st: ModelStructure): number | null => {
    const v = modelStructureVoxels(g, st);
    if (!v.length) return null;
    let n = 0;
    for (const i of v) if (removed[i]) n++;
    return n / v.length;
  };
  for (const st of model.structures) {
    const S = samplesOf(st);
    if (!S.length) continue;
    let sd = Infinity, inside = 0, covered = 0;
    const tol = Math.max(...g.spacing) * 2; // malhas suavizadas/decimadas ficam até ~2 voxels fora do limite
    for (const { p, r } of S) {
      const id = idxOf(g, p);
      const isIn = id >= 0 && removed[id] === 1;
      const n = bIdx.nearest(p, maxMm + 10);
      const dB = n ? n.d : maxMm + 10;
      const v = isIn ? -dB - r : dB - r;
      if (isIn) inside++;
      if (isIn || dB <= tol) covered++;
      sd = Math.min(sd, v);
    }
    if (sd > maxMm) continue;
    const sigma = Math.max(0.5, st.sigmaMm);
    rows.push({
      id: st.id, name: st.name, kind: st.kind, critical: st.critical, source: st.source, sigmaMm: st.sigmaMm,
      signedMm: sd, insideFrac: inside / S.length, removedFrac: sd > 0 ? 0 : volRemoved(st) ?? (st.mesh ? covered : inside) / S.length, pInField: normalCdf(-sd / sigma),
      status: sd <= 0 ? 'no campo' : sd < marginMm ? 'junto' : 'afastada',
    });
  }
  return rows.sort((a, b) => b.pInField - a.pInField || a.signedMm - b.signedMm);
}

// ---------------------------------------------------------------- níveis ganglionares a partir do modelo
/** Papéis que o mapa de níveis precisa, com o nome que lymph.landmarks() reconhece e as peças do modelo. */
const LEVEL_ROLES: { test: RegExp; name: string; ids: string[] }[] = [
  { test: /hioide/, name: 'Osso hioide (modelo)', ids: ['hyoid'] },
  { test: /cricoide/, name: 'Cartilagem cricoide (modelo)', ids: ['cric'] },
  { test: /esternocleidomastoideu dta/, name: 'Músculo esternocleidomastoideu dta. (modelo)', ids: ['scm:R'] },
  { test: /esternocleidomastoideu esq/, name: 'Músculo esternocleidomastoideu esq. (modelo)', ids: ['scm:L'] },
  { test: /submandibular dta/, name: 'Glândula submandibular dta. (modelo)', ids: ['smg:R'] },
  { test: /submandibular esq/, name: 'Glândula submandibular esq. (modelo)', ids: ['smg:L'] },
  { test: /carótida(?!.*externa).*dta|carótida dta/, name: 'Artéria carótida dta. (modelo)', ids: ['cca:R', 'ica:R'] },
  { test: /carótida(?!.*externa).*esq|carótida esq/, name: 'Artéria carótida esq. (modelo)', ids: ['cca:L', 'ica:L'] },
  { test: /jugular.*dta/, name: 'Veia jugular interna dta. (modelo)', ids: ['ijv:R'] },
  { test: /jugular.*esq/, name: 'Veia jugular interna esq. (modelo)', ids: ['ijv:L'] },
];

/**
 * Completa as estruturas do doente com as do modelo onde faltam (só os papéis que o mapa de níveis usa) e
 * corre o mapa de níveis. Devolve os níveis e quais os papéis que vieram do modelo.
 */
export function modelNeckLevels(model: Pick<NeckModel, 'structures'>, vol: Volume, labels: Uint8Array, structs: Uint8Array | null, depth: Uint16Array, names: Map<number, string>, midX: number) {
  const synth = structs ? structs.slice() : new Uint8Array(labels.length);
  const synthNames = new Map(names);
  let next = Math.max(0, ...names.keys()) + 1;
  const fromModel: string[] = [];
  const lower = [...names.values()].map((n) => n.toLowerCase());
  for (const role of LEVEL_ROLES) {
    if (lower.some((n) => role.test.test(n))) continue;
    if (next > 255) break;
    const parts = model.structures.filter((s) => role.ids.includes(s.id));
    if (!parts.length) continue;
    const id = next++;
    let n = 0;
    for (const st of parts)
      for (const v of modelStructureVoxels(vol, st))
        if (!synth[v] && labels[v] !== LABEL_NONE && labels[v] !== LABEL_AIR) {
          synth[v] = id;
          n++;
        }
    if (!n) continue;
    synthNames.set(id, role.name);
    fromModel.push(role.name.replace(' (modelo)', ''));
  }
  // limite inferior: sem clavícula segmentada, usa a incisura jugular do modelo
  const levels = neckLevels(vol, labels, synth, depth, synthNames, midX) as Map<string, number[]>;
  return { levels, fromModel };
}

// ---------------------------------------------------------------- espaços fasciais
export interface FascialSpace {
  id: string;
  name: string;
  color: string;
  mesh: MeshData | null;
  volumeMl: number;
  tumorMl: number;
  /** fração do tumor neste espaço */
  tumorFrac: number;
}

const SPACE_DEFS = [
  { id: 'carotid:R', name: 'Espaço carotídeo dto.', color: '#ef5350' },
  { id: 'carotid:L', name: 'Espaço carotídeo esq.', color: '#ef5350' },
  { id: 'visceral', name: 'Espaço visceral', color: '#66bb6a' },
  { id: 'retro', name: 'Espaço retrofaríngeo', color: '#ffa726' },
  { id: 'prevert', name: 'Espaço pré-vertebral', color: '#8d6e63' },
  { id: 'para:R', name: 'Espaço parafaríngeo dto.', color: '#42a5f5' },
  { id: 'para:L', name: 'Espaço parafaríngeo esq.', color: '#42a5f5' },
] as const;

/**
 * Espaços fasciais aproximados a partir do modelo (numa grelha de 2 mm):
 *  - carotídeo: envolve carótida, jugular interna e vago (+3 mm);
 *  - visceral (abaixo do hioide): medial às bainhas carotídeas, da frente da traqueia/tiroide até atrás do esófago;
 *  - retrofaríngeo: lâmina de 4 mm à frente da fáscia pré-vertebral, entre as bainhas;
 *  - pré-vertebral: 14 mm à frente da coluna (longos do pescoço/cabeça), ±28 mm;
 *  - parafaríngeo (acima do hioide): entre a faringe e o espaço carotídeo, à frente deste.
 * É uma aproximação geométrica para orientar, não um contorno fascial.
 */
export function fascialSpaces(model: Pick<NeckModel, 'structures' | 'landmarks'>, vol: Geo, labels: Uint8Array, structs: Uint8Array | null, names: Map<number, string>, midX: number, step = 2): FascialSpace[] {
  const S = (id: string) => model.structures.find((s) => s.id === id);
  const L = (k: string) => model.landmarks.find((l) => l.key === k)?.pos ?? null;
  const hy = L('Hy');
  if (!hy) throw new Error('Falta o hioide no modelo.');
  const curve = (id: string) => {
    const s = S(id);
    return s?.pts && s.pts.length >= 2 ? { pts: [...s.pts].sort((a, b) => a[2] - b[2]), r: s.r?.[0] ?? 2 } : null;
  };
  const atZ = (c: { pts: Vec3[] } | null, z: number): Vec3 | null => {
    if (!c) return null;
    const p = c.pts;
    if (z < p[0][2] - 2 || z > p[p.length - 1][2] + 2) return null;
    for (let i = 0; i + 1 < p.length; i++)
      if (p[i][2] <= z && p[i + 1][2] >= z) {
        const t = (z - p[i][2]) / Math.max(1e-6, p[i + 1][2] - p[i][2]);
        return [p[i][0] + (p[i + 1][0] - p[i][0]) * t, p[i][1] + (p[i + 1][1] - p[i][1]) * t, z];
      }
    return z < p[0][2] ? p[0] : p[p.length - 1];
  };
  const pv = (['PVgo', 'PVhy', 'PVcr', 'PVlow'].map(L).filter(Boolean) as Vec3[]).sort((a, b) => a[2] - b[2]);
  const pvY = (z: number) => {
    if (!pv.length) return hy[1] + 36;
    if (z <= pv[0][2]) return pv[0][1];
    if (z >= pv[pv.length - 1][2]) return pv[pv.length - 1][1];
    for (let i = 0; i + 1 < pv.length; i++) if (pv[i][2] <= z && pv[i + 1][2] >= z) return pv[i][1] + ((pv[i + 1][1] - pv[i][1]) * (z - pv[i][2])) / Math.max(1e-6, pv[i + 1][2] - pv[i][2]);
    return pv[0][1];
  };
  const side = (s: 'R' | 'L') => ({ cca: curve(`cca:${s}`), ica: curve(`ica:${s}`), ijv: curve(`ijv:${s}`), vag: curve(`vagus:${s}`) });
  const sides = { R: side('R'), L: side('L') };
  const eso = curve('eso');
  const trachea: Lumen2D[] = trackTrachea({ vol: vol as Volume, labels, midX }, Infinity);
  const lumAt = (z: number) => {
    let b: Lumen2D | null = null;
    for (const l of trachea) if (!b || Math.abs(l.z - z) < Math.abs(b.z - z)) b = l;
    return b && Math.abs(b.z - z) < 3 ? b : null;
  };
  const thy = ['thy:R', 'thy:L', 'isth'].map(S).filter(Boolean) as ModelStructure[];
  const thyFrontY = (z: number) => {
    let m = Infinity;
    for (const t of thy) {
      if (!t.mesh) continue;
      const P = t.mesh.positions;
      for (let i = 0; i < P.length; i += 3) if (Math.abs(P[i + 2] - z) < 3) m = Math.min(m, P[i + 1]);
    }
    return m;
  };
  // caixa: à volta das bainhas e da coluna
  const allPts = [sides.R, sides.L].flatMap((x) => [x.cca, x.ica, x.ijv].flatMap((c) => c?.pts ?? []));
  if (!allPts.length) throw new Error('O modelo não tem carótidas/jugulares.');
  const zMin = Math.min(...allPts.map((p) => p[2])), zMax = Math.max(...allPts.map((p) => p[2]));
  const xMin = midX - 75, xMax = midX + 75;
  const yMin = Math.min(...allPts.map((p) => p[1])) - 45, yMax = Math.max(...allPts.map((p) => p[1]), pvY(hy[2])) + 25;
  const gx = Math.ceil((xMax - xMin) / step) + 1, gy = Math.ceil((yMax - yMin) / step) + 1, gz = Math.ceil((zMax - zMin) / step) + 1;
  const code = new Uint8Array(gx * gy * gz); // 0 nenhum, 1..7 índice em SPACE_DEFS
  const segDist2D = (p: Vec3, a: Vec3, b: Vec3) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], L2 = ux * ux + uy * uy;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy) / L2)) : 0;
    return { d: Math.hypot(p[0] - (a[0] + ux * t), p[1] - (a[1] + uy * t)), t };
  };
  for (let kz = 0; kz < gz; kz++) {
    const z = zMin + kz * step;
    const per = (['R', 'L'] as const).map((s) => {
      const x = sides[s];
      const art = (x.ica && z > (x.cca?.pts.at(-1)?.[2] ?? -Infinity) ? atZ(x.ica, z) : atZ(x.cca, z)) ?? atZ(x.ica, z);
      const vein = atZ(x.ijv, z), vag = atZ(x.vag, z);
      return { s, art, vein, vag, rA: (x.cca?.r ?? 3.5) + 3, rV: (x.ijv?.r ?? 5.5) + 3 };
    });
    const lum = lumAt(z), e = atZ(eso, z), pvy = pvY(z);
    const medR = per[0].art ? Math.abs(per[0].art[0] - midX) - per[0].rA : 18;
    const medL = per[1].art ? Math.abs(per[1].art[0] - midX) - per[1].rA : 18;
    const tf = z <= hy[2] ? thyFrontY(z) : Infinity;
    const visFront = Math.min(lum ? lum.yMin - 6 : Infinity, tf - 2, e ? e[1] - 10 : Infinity);
    const visBack = e ? e[1] + (eso?.r ?? 7) + 1 : lum ? lum.yMax + 12 : pvy - 5;
    for (let ky = 0; ky < gy; ky++) {
      const y = yMin + ky * step;
      for (let kx = 0; kx < gx; kx++) {
        const x = xMin + kx * step;
        const id = idxOf(vol, [x, y, z]);
        if (id < 0) continue;
        const lab = labels[id];
        if (lab === LABEL_NONE || lab === LABEL_AIR || lab === LABEL_BONE) continue;
        const p: Vec3 = [x, y, z];
        const dx = x - midX, si = dx < 0 ? 0 : 1, P = per[si], med = si === 0 ? medR : medL;
        let c = 0;
        // carotídeo
        if (P.art || P.vein) {
          const a = P.art ?? P.vein!, b = P.vein ?? P.art!;
          const { d, t } = segDist2D(p, a, b);
          let inC = d <= P.rA + (P.rV - P.rA) * t;
          if (!inC && P.vag) inC = Math.hypot(x - P.vag[0], y - P.vag[1]) <= 4;
          if (inC) c = si === 0 ? 1 : 2;
        }
        if (!c && Math.abs(dx) < med - 1) {
          if (z <= hy[2] && Number.isFinite(visFront) && y >= visFront && y <= visBack) c = 3;
          else if (y >= pvy - 5 && y < pvy - 1 && Math.abs(dx) < Math.min(med - 1, 25)) c = 4;
        }
        if (!c && y >= pvy - 1 && y <= pvy + 14 && Math.abs(dx) < 28) c = 5;
        if (!c && z > hy[2] + 12 && P.art) {
          const ax = Math.abs(P.art[0] - midX);
          if (Math.abs(dx) >= 10 && Math.abs(dx) <= ax + 4 && y >= P.art[1] - 22 && y <= P.art[1] - P.rA) c = si === 0 ? 6 : 7;
        }
        code[kx + gx * (ky + gy * kz)] = c;
      }
    }
  }
  // tumor por espaço
  const tumorIds = new Set<number>();
  for (const [id, n] of names) if (/tumor|neoplasia|les[aã]o tumoral/i.test(n)) tumorIds.add(id);
  const tumorCount = new Float64Array(SPACE_DEFS.length + 1);
  let tumorTot = 0;
  const vml = (vol.spacing[0] * vol.spacing[1] * vol.spacing[2]) / 1000;
  if (structs && tumorIds.size)
    for (let i = 0; i < structs.length; i++) {
      if (!tumorIds.has(structs[i])) continue;
      tumorTot++;
      const p = posOf(vol, i);
      const kx = Math.round((p[0] - xMin) / step), ky = Math.round((p[1] - yMin) / step), kz = Math.round((p[2] - zMin) / step);
      if (kx < 0 || ky < 0 || kz < 0 || kx >= gx || ky >= gy || kz >= gz) continue;
      tumorCount[code[kx + gx * (ky + gy * kz)]]++;
    }
  const cellMl = step ** 3 / 1000;
  return SPACE_DEFS.map((d, i) => {
    const f = new Float32Array(code.length);
    let n = 0;
    for (let q = 0; q < code.length; q++) if (code[q] === i + 1) {
      f[q] = 1;
      n++;
    }
    const mesh = n > 8 ? surfaceNets(f, [gx, gy, gz], 0.5, [xMin, yMin, zMin], [step, step, step]) : null;
    return { id: d.id, name: d.name, color: d.color, mesh: mesh && mesh.indices.length ? mesh : null, volumeMl: n * cellMl, tumorMl: tumorCount[i + 1] * vml, tumorFrac: tumorTot ? tumorCount[i + 1] / tumorTot : 0 };
  });
}

// ---------------------------------------------------------------- registo de exatidão
export interface AccuracyEntry {
  /** data (ms) */
  t: number;
  /** id da estrutura do modelo (ex.: rln:R) */
  id: string;
  name: string;
  kind: Kind;
  source: Source;
  errMm: number;
  sigmaMm: number;
}

/** Distância (mm) de um ponto à estrutura do modelo (linha menos raio, ou malha). */
export function distanceToStructure(st: ModelStructure, p: Vec3): number {
  let m = Infinity;
  for (const s of samplesOf(st)) m = Math.min(m, Math.max(0, dist(s.p, p) - s.r));
  return m;
}

export const baseId = (id: string) => id.split(':')[0];

export interface AccuracyStat {
  base: string;
  name: string;
  n: number;
  meanMm: number;
  medianMm: number;
  maxMm: number;
  /** fração dos erros dentro de 2σ previstos (esperado ≈ 95 % se σ estiver bem calibrado) */
  within2s: number;
  /** fator de calibração da incerteza: RMS(erro/σ) (1 = bem calibrado) */
  scale: number;
}

export function accuracyStats(entries: AccuracyEntry[]): AccuracyStat[] {
  const by = new Map<string, AccuracyEntry[]>();
  for (const e of entries) {
    const b = baseId(e.id);
    if (!by.has(b)) by.set(b, []);
    by.get(b)!.push(e);
  }
  const stat = (base: string, es: AccuracyEntry[], name: string): AccuracyStat => {
    const err = es.map((e) => e.errMm).sort((a, b) => a - b);
    const z2 = es.map((e) => (e.errMm / Math.max(0.5, e.sigmaMm)) ** 2);
    return {
      base, name, n: es.length,
      meanMm: err.reduce((a, b) => a + b, 0) / err.length,
      medianMm: err.length % 2 ? err[(err.length - 1) / 2] : (err[err.length / 2 - 1] + err[err.length / 2]) / 2,
      maxMm: err[err.length - 1],
      within2s: es.filter((e) => e.errMm <= 2 * e.sigmaMm).length / es.length,
      scale: Math.sqrt(z2.reduce((a, b) => a + b, 0) / z2.length),
    };
  };
  const rows = [...by].map(([b, es]) => stat(b, es, es[0].name.replace(/ (dta|esq)\.?$/, ''))).sort((a, b) => b.n - a.n);
  if (entries.length) rows.push(stat('*', entries, 'Todas'));
  return rows;
}

/**
 * Calibração local: multiplica a incerteza de cada estrutura pelo fator medido (estruturas com ≥ minN registos;
 * fator limitado a 0,5–3). Devolve as estruturas alteradas.
 */
export function applyCalibration(model: Pick<NeckModel, 'structures'>, stats: AccuracyStat[], minN = 3): string[] {
  const f = new Map(stats.filter((s) => s.base !== '*' && s.n >= minN).map((s) => [s.base, Math.min(3, Math.max(0.5, s.scale))]));
  const out: string[] = [];
  for (const st of model.structures) {
    if (st.source === 'imagem') continue;
    const k = f.get(baseId(st.id));
    if (!k) continue;
    st.sigma = st.sigma.map((x) => x * k);
    st.sigmaMm *= k;
    out.push(st.id);
  }
  return out;
}

// ---------------------------------------------------------------- validação em TAC real
/**
 * Erro da carótida comum do modelo contra o lúmen contrastado da TAC (sem IA): em cada corte entre 3 cm abaixo da
 * cricoide e o hioide, procura manchas de 150–600 HU (15–120 mm²) num raio de 30 mm do ponto do modelo, lateral à
 * traqueia (|dx| > 12 mm), e escolhe a mais medial (a carótida é medial à jugular). Devolve o erro por lado
 * (mediana, máximo, nº de cortes) ou null se não houver contraste/manchas.
 */
export function carotidLumenError(model: Pick<NeckModel, 'structures' | 'landmarks'>, vol: Volume, midX: number) {
  const L = (k: string) => model.landmarks.find((l) => l.key === k)?.pos ?? null;
  const hy = L('Hy'), cr = L('Cr');
  if (!hy || !cr) return null;
  const [nx, ny, nz] = vol.dims, sp = vol.spacing, o = vol.origin;
  const out: Record<string, { medianMm: number; maxMm: number; n: number } | null> = {};
  for (const S of ['R', 'L'] as const) {
    const st = model.structures.find((s) => s.id === `cca:${S}`);
    if (!st?.pts) {
      out[S] = null;
      continue;
    }
    const pts = [...st.pts].sort((a, b) => a[2] - b[2]);
    const errs: number[] = [];
    for (let z = cr[2] - 30; z <= hy[2]; z += 4) {
      const k = Math.round((z - o[2]) / sp[2]);
      if (k < 0 || k >= nz) continue;
      let p: Vec3 | null = null;
      for (let i = 0; i + 1 < pts.length; i++)
        if (pts[i][2] <= z && pts[i + 1][2] >= z) {
          const t = (z - pts[i][2]) / Math.max(1e-6, pts[i + 1][2] - pts[i][2]);
          p = [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t, z];
        }
      if (!p) continue;
      // componentes conexas 2D das manchas brilhantes na janela
      const R = 30, i0 = Math.max(0, Math.round((p[0] - R - o[0]) / sp[0])), i1 = Math.min(nx - 1, Math.round((p[0] + R - o[0]) / sp[0]));
      const j0 = Math.max(0, Math.round((p[1] - R - o[1]) / sp[1])), j1 = Math.min(ny - 1, Math.round((p[1] + R - o[1]) / sp[1]));
      const w = i1 - i0 + 1, h = j1 - j0 + 1;
      const lab = new Int32Array(w * h).fill(-1);
      const bright = (i: number, j: number) => {
        const v = vol.data[i + nx * (j + ny * k)];
        return v >= 150 && v <= 600;
      };
      let best: { c: Vec3; ax: number } | null = null;
      let comp = 0;
      for (let jj = 0; jj < h; jj++)
        for (let ii = 0; ii < w; ii++) {
          if (lab[ii + w * jj] >= 0 || !bright(i0 + ii, j0 + jj)) continue;
          const stack = [ii + w * jj];
          lab[ii + w * jj] = comp;
          let n = 0, sx = 0, sy = 0;
          while (stack.length) {
            const q = stack.pop()!;
            const a = q % w, b = Math.floor(q / w);
            n++;
            sx += o[0] + (i0 + a) * sp[0];
            sy += o[1] + (j0 + b) * sp[1];
            for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const A = a + da, B = b + db;
              if (A < 0 || B < 0 || A >= w || B >= h || lab[A + w * B] >= 0 || !bright(i0 + A, j0 + B)) continue;
              lab[A + w * B] = comp;
              stack.push(A + w * B);
            }
          }
          comp++;
          const area = n * sp[0] * sp[1];
          if (area < 15 || area > 120) continue;
          const c: Vec3 = [sx / n, sy / n, z];
          if (Math.hypot(c[0] - p[0], c[1] - p[1]) > R || Math.abs(c[0] - midX) < 12 || (c[0] - midX) * (S === 'R' ? -1 : 1) < 0) continue;
          const ax = Math.abs(c[0] - midX);
          if (!best || ax < best.ax) best = { c, ax };
        }
      if (best) errs.push(Math.hypot(best.c[0] - p[0], best.c[1] - p[1]));
    }
    errs.sort((a, b) => a - b);
    out[S] = errs.length >= 3 ? { medianMm: errs[Math.floor(errs.length / 2)], maxMm: errs[errs.length - 1], n: errs.length } : null;
  }
  return out;
}
