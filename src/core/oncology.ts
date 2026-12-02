/**
 * Planeamento oncológico: margens 3D, ressecção tumor + margem, volume removido por estrutura,
 * relação tumor–mandíbula, níveis do esvaziamento cervical e trajetos nervosos estimados.
 * Tudo são medidas e estimativas geométricas para apoiar (não substituir) a decisão do cirurgião.
 */
import { LABEL_AIR, LABEL_BONE, LABEL_FAT, LABEL_NONE, LABEL_SOFT } from './labels';
import { chamferDistance } from './segmentation';
import { landmarks } from './lymph';
import type { Diff, EditContext } from './edits';
import type { Vec3, Volume } from './volume';

const posOf = (v: Pick<Volume, 'dims' | 'spacing' | 'origin'>, id: number): Vec3 => {
  const [nx, ny] = v.dims;
  const i = id % nx, j = Math.floor(id / nx) % ny, k = Math.floor(id / (nx * ny));
  return [v.origin[0] + i * v.spacing[0], v.origin[1] + j * v.spacing[1], v.origin[2] + k * v.spacing[2]];
};

/** Máscara do tumor + margem (mm), limitada ao corpo. */
export function marginMask(ctx: EditContext, structs: Uint8Array, tumorIds: Set<number>, marginMm: number): { mask: Uint8Array; dist: Float32Array } {
  const n = structs.length;
  const seed = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (tumorIds.has(structs[i])) seed[i] = 1;
  const dist = chamferDistance(seed, ctx.dims, ctx.spacing, marginMm + 2);
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (dist[i] <= marginMm && ctx.labels[i] !== LABEL_NONE) mask[i] = 1;
  return { mask, dist };
}

export interface MarginResectionOptions {
  /** voxels a preservar (estruturas críticas) */
  protect?: Uint8Array;
  /** incluir osso na ressecção (ressecção composta) */
  includeBone: boolean;
  /** incluir pele (se a margem atinge a pele) */
  includeSkin: boolean;
}

/** Remove o tumor e a margem (em bloco), preservando o que for pedido. */
export function resectWithMargin(ctx: EditContext, mask: Uint8Array, o: MarginResectionOptions): Diff {
  const idx: number[] = [], bef: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const l = ctx.labels[i];
    if (l === LABEL_NONE) continue;
    if (o.protect && o.protect[i]) continue;
    if (!o.includeBone && l === LABEL_BONE) continue;
    if (!o.includeSkin && l === 1) continue;
    idx.push(i);
    bef.push(l);
    ctx.labels[i] = LABEL_NONE;
  }
  return { indices: Int32Array.from(idx), before: Uint8Array.from(bef), after: new Uint8Array(idx.length) };
}

export interface RemovedRow {
  id: number;
  name: string;
  removedMm3: number;
  totalMm3: number;
  pct: number;
}

/** Volume de cada estrutura removido por uma operação (ex.: língua residual após glossectomia). */
export function removedPerStructure(d: Diff, structs: Uint8Array, names: Map<number, string>, voxelMm3: number): RemovedRow[] {
  const rem = new Map<number, number>();
  for (let q = 0; q < d.indices.length; q++) {
    if (d.after[q] !== LABEL_NONE) continue;
    const s = structs[d.indices[q]];
    if (s) rem.set(s, (rem.get(s) ?? 0) + 1);
  }
  const tot = new Map<number, number>();
  for (const s of structs) if (s && rem.has(s)) tot.set(s, (tot.get(s) ?? 0) + 1);
  return [...rem]
    .map(([id, n]) => ({ id, name: names.get(id) ?? `#${id}`, removedMm3: n * voxelMm3, totalMm3: (tot.get(id) ?? n) * voxelMm3, pct: (100 * n) / (tot.get(id) ?? n) }))
    .sort((a, b) => b.removedMm3 - a.removedMm3);
}

export interface TumorBoneRelation {
  minDistMm: number;
  contactAreaMm2: number;
  nearest: Vec3;
  /** altura vertical da mandíbula no ponto mais próximo (mm) */
  boneHeightMm: number;
  /** espessura máxima do tumor (2 × maior distância ao seu contorno), mm */
  tumorThicknessMm: number;
  tumorVolumeCm3: number;
  /** altura óssea que restaria acima/abaixo de uma ressecção marginal com a margem pedida */
  residualHeightMm?: number;
}

/** Relação do tumor com a mandíbula (ou outro osso dado por máscara). */
export function tumorBoneRelation(vol: Volume, structs: Uint8Array, tumorIds: Set<number>, bone: Uint8Array, marginMm = 10): TumorBoneRelation | null {
  const n = structs.length;
  const tumor = new Uint8Array(n);
  let tv = 0;
  for (let i = 0; i < n; i++) if (tumorIds.has(structs[i])) {
    tumor[i] = 1;
    tv++;
  }
  if (!tv) return null;
  const dBone = chamferDistance(bone, vol.dims, vol.spacing, 80);
  let best = -1, bd = Infinity, contact = 0;
  for (let i = 0; i < n; i++) {
    if (!tumor[i]) continue;
    if (dBone[i] < bd) {
      bd = dBone[i];
      best = i;
    }
    if (dBone[i] <= 1.5 * vol.spacing[0]) contact++;
  }
  // espessura: distância interna máxima
  const outside = new Uint8Array(n);
  for (let i = 0; i < n; i++) outside[i] = tumor[i] ? 0 : 1;
  const dIn = chamferDistance(outside, vol.dims, vol.spacing, 80);
  let maxIn = 0;
  for (let i = 0; i < n; i++) if (tumor[i] && dIn[i] > maxIn) maxIn = dIn[i];
  // altura óssea na coluna vertical mais próxima do tumor
  const p = posOf(vol, best);
  const [nx, ny, nz] = vol.dims;
  // procura o voxel de osso mais próximo do ponto (vizinhança 15 mm)
  let bi = -1, bdist = Infinity;
  const R = Math.ceil(15 / vol.spacing[0]);
  const ci = Math.round((p[0] - vol.origin[0]) / vol.spacing[0]), cj = Math.round((p[1] - vol.origin[1]) / vol.spacing[1]), ck = Math.round((p[2] - vol.origin[2]) / vol.spacing[2]);
  for (let dk = -R; dk <= R; dk++)
    for (let dj = -R; dj <= R; dj++)
      for (let di = -R; di <= R; di++) {
        const i = ci + di, j = cj + dj, k = ck + dk;
        if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
        const id = i + nx * (j + ny * k);
        if (!bone[id]) continue;
        const d = di * di + dj * dj + dk * dk;
        if (d < bdist) {
          bdist = d;
          bi = id;
        }
      }
  let height = 0, zTop = -Infinity, zBot = Infinity;
  if (bi >= 0) {
    const i = bi % nx, j = Math.floor(bi / nx) % ny;
    for (let k = 0; k < nz; k++)
      if (bone[i + nx * (j + ny * k)]) {
        const z = vol.origin[2] + k * vol.spacing[2];
        zTop = Math.max(zTop, z);
        zBot = Math.min(zBot, z);
      }
    height = Number.isFinite(zTop) ? zTop - zBot + vol.spacing[2] : 0;
  }
  // ressecção marginal: osso que fica do lado oposto ao tumor depois de retirar (margem − distância) de altura
  let residual: number | undefined;
  if (height > 0) {
    const inv = Math.max(0, marginMm - bd); // altura de osso a incluir na margem
    residual = height - inv;
  }
  return {
    minDistMm: bd,
    contactAreaMm2: contact * vol.spacing[0] * vol.spacing[1],
    nearest: p,
    boneHeightMm: height,
    tumorThicknessMm: 2 * maxIn,
    tumorVolumeCm3: (tv * vol.spacing[0] * vol.spacing[1] * vol.spacing[2]) / 1000,
    residualHeightMm: residual,
  };
}

// ---------------------------------------------------------------- esvaziamento cervical

export const NECK_LEVELS = ['IA', 'IB', 'IIA', 'IIB', 'III', 'IV', 'VA', 'VB', 'VI'] as const;

/**
 * Atribui a cada voxel de gordura/partes moles do pescoço (fora das estruturas nomeadas) um nível
 * ganglionar (Som et al.), por lado. Devolve um mapa nível → índices de voxels.
 * Aproximação geométrica a partir dos marcos segmentados.
 */
export function neckLevels(vol: Volume, labels: Uint8Array, structs: Uint8Array, depth: Uint16Array, names: Map<number, string>, midX: number) {
  const L = landmarks(vol, structs, names);
  if (L.hyoidZ === undefined) throw new Error('É preciso o osso hioide (IA "Ossos e vasos do pescoço").');
  const [nx, ny, nz] = vol.dims;
  const sl = nx * ny;
  const sp = vol.spacing, o = vol.origin;
  // tabelas por corte axial (k) e lado
  type Side = 'dta' | 'esq';
  const per = (vox: number[] | undefined, f: (p: Vec3, acc: number) => number, init: number) => {
    const t = new Float32Array(nz).fill(init);
    for (const id of vox ?? []) {
      const p = posOf(vol, id);
      const k = Math.floor(id / sl);
      t[k] = f(p, t[k]);
    }
    // espalha ±3 cortes para cobrir buracos
    const s = t.slice();
    for (let k = 0; k < nz; k++)
      for (let d = -3; d <= 3; d++) {
        const kk = k + d;
        if (kk < 0 || kk >= nz) continue;
        if (init === -Infinity ? s[kk] > t[k] : s[kk] < t[k]) t[k] = s[kk];
      }
    return t;
  };
  const scmMaxY: Record<Side, Float32Array> = {
    dta: per(L.scm.dta, (p, a) => Math.max(a, p[1]), -Infinity),
    esq: per(L.scm.esq, (p, a) => Math.max(a, p[1]), -Infinity),
  };
  const submMaxY: Record<Side, Float32Array> = {
    dta: per(L.subm.dta, (p, a) => Math.max(a, p[1]), -Infinity),
    esq: per(L.subm.esq, (p, a) => Math.max(a, p[1]), -Infinity),
  };
  const ijMaxY: Record<Side, Float32Array> = {
    dta: per(L.jugular.dta, (p, a) => Math.max(a, p[1]), -Infinity),
    esq: per(L.jugular.esq, (p, a) => Math.max(a, p[1]), -Infinity),
  };
  const carMed: Record<Side, Float32Array> = {
    dta: per(L.carotid.dta, (p, a) => Math.min(a, Math.abs(p[0] - midX)), Infinity),
    esq: per(L.carotid.esq, (p, a) => Math.min(a, Math.abs(p[0] - midX)), Infinity),
  };
  // limite posterior: bordo anterior do trapézio (se segmentado) ou corpo vertebral
  const trapIds = new Set([...names].filter(([, nm]) => /trapézio/i.test(nm)).map(([id]) => id));
  const vertIds = new Set([...names].filter(([, nm]) => /vértebra|paravertebra/i.test(nm)).map(([id]) => id));
  const trapMinY = new Float32Array(nz).fill(Infinity);
  const vertMinY = new Float32Array(nz).fill(Infinity);
  for (let i = 0; i < structs.length; i++) {
    const s = structs[i];
    if (!s) continue;
    if (trapIds.has(s) || vertIds.has(s)) {
      const k = Math.floor(i / sl), y = o[1] + (Math.floor(i / nx) % ny) * sp[1];
      if (trapIds.has(s)) trapMinY[k] = Math.min(trapMinY[k], y);
      else vertMinY[k] = Math.min(vertMinY[k], y);
    }
  }
  const zTopLimit = L.hyoidZ + 45; // aproximação do bordo inferior da mandíbula / base do crânio
  const zBot = L.claviculeTopZ ?? -Infinity;
  const cric = L.cricoidBottomZ ?? L.hyoidZ - 35;
  const out = new Map<string, number[]>();
  for (let k = 0; k < nz; k++) {
    const z = o[2] + k * sp[2];
    if (z > zTopLimit || z < zBot - 5) continue;
    for (let j = 0; j < ny; j++) {
      const y = o[1] + j * sp[1];
      for (let i = 0; i < nx; i++) {
        const id = i + nx * (j + ny * k);
        const l = labels[id];
        if ((l !== LABEL_FAT && l !== LABEL_SOFT) || structs[id] || depth[id] < 30) continue;
        const x = o[0] + i * sp[0];
        const dx = x - midX;
        const side: Side = dx < 0 ? 'dta' : 'esq';
        // limite posterior
        const post = Number.isFinite(trapMinY[k]) ? trapMinY[k] : Number.isFinite(vertMinY[k]) ? vertMinY[k] : Infinity;
        if (y > post) continue;
        let level: string;
        const scm = scmMaxY[side][k];
        const med = Number.isFinite(carMed[side][k]) ? carMed[side][k] : 18;
        if (z <= L.hyoidZ && Math.abs(dx) < med) level = 'VI';
        else if (Number.isFinite(scm) && y > scm) level = z > cric ? 'VA' : 'VB';
        else if (z > L.hyoidZ) {
          if (Number.isFinite(submMaxY[side][k]) && y < submMaxY[side][k]) level = Math.abs(dx) < 12 ? 'IA' : 'IB';
          else level = Number.isFinite(ijMaxY[side][k]) && y > ijMaxY[side][k] ? 'IIB' : 'IIA';
        } else level = z > cric ? 'III' : 'IV';
        if (level === 'IV' && Number.isFinite(scm) && y > scm) level = 'VB';
        const key = level === 'IA' || level === 'VI' ? level : `${level} ${side}.`;
        let a = out.get(key);
        if (!a) out.set(key, (a = []));
        a.push(id);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- trajetos nervosos estimados

/** Rasteriza um tubo (polilinha, raio mm) numa lista de índices de voxels. */
export function rasterTube(v: Pick<Volume, 'dims' | 'spacing' | 'origin'>, pts: Vec3[], radius: number): number[] {
  const [nx, ny, nz] = v.dims;
  const out = new Set<number>();
  for (let s = 0; s + 1 < pts.length; s++) {
    const a = pts[s], b = pts[s + 1];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const n = Math.max(1, Math.ceil(L / (v.spacing[0] * 0.5)));
    for (let q = 0; q <= n; q++) {
      const t = q / n;
      const c = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      const R = Math.ceil(radius / v.spacing[0]);
      const ci = Math.round((c[0] - v.origin[0]) / v.spacing[0]), cj = Math.round((c[1] - v.origin[1]) / v.spacing[1]), ck = Math.round((c[2] - v.origin[2]) / v.spacing[2]);
      for (let dk = -R; dk <= R; dk++)
        for (let dj = -R; dj <= R; dj++)
          for (let di = -R; di <= R; di++) {
            if ((di * di + dj * dj + dk * dk) * v.spacing[0] ** 2 > radius * radius) continue;
            const i = ci + di, j = cj + dj, k = ck + dk;
            if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
            out.add(i + nx * (j + ny * k));
          }
    }
  }
  return [...out];
}

export interface NerveEstimate {
  name: string;
  points: Vec3[];
  note: string;
}

/**
 * Trajetos ESTIMADOS (não visíveis na TAC) a partir de marcos:
 *  - nervo espinhal acessório: do bordo posterior da veia jugular interna, na base do crânio, cruza o
 *    nível II, entra no ECM no seu terço superior, emerge no bordo posterior do ECM (≈ junção do terço
 *    superior com o médio) e cruza o nível V até ao bordo anterior do trapézio;
 *  - ramo marginal mandibular do nervo facial: ao longo do bordo inferior da mandíbula, do ângulo até
 *    ao cruzamento dos vasos faciais, até ~1–2 cm abaixo do bordo.
 */
export function estimateNerves(vol: Volume, structs: Uint8Array, names: Map<number, string>, midX: number): NerveEstimate[] {
  const byName = (re: RegExp) => {
    const ids = new Set([...names].filter(([, n]) => re.test(n)).map(([id]) => id));
    const pts: Vec3[] = [];
    if (!ids.size) return pts;
    for (let i = 0; i < structs.length; i++) if (ids.has(structs[i])) pts.push(posOf(vol, i));
    return pts;
  };
  const out: NerveEstimate[] = [];
  for (const side of ['dta', 'esq'] as const) {
    const sideOk = (p: Vec3) => (side === 'dta' ? p[0] < midX : p[0] > midX);
    const lat = side === 'dta' ? -1 : 1;
    // ---- espinhal acessório
    const scm = byName(new RegExp(`esternocleidomastoideu ${side}`, 'i'));
    const ij = byName(new RegExp(`jugular.*${side}`, 'i'));
    if (scm.length > 50) {
      const zs = scm.map((p) => p[2]);
      const zTop = Math.max(...zs), zBot = Math.min(...zs);
      const at = (z: number) => {
        const ps = scm.filter((p) => Math.abs(p[2] - z) < 3);
        const c: Vec3 = [ps.reduce((a, p) => a + p[0], 0) / ps.length, ps.reduce((a, p) => a + p[1], 0) / ps.length, z];
        const post = ps.reduce((a, p) => (p[1] > a[1] ? p : a));
        return { c, post };
      };
      const len = zTop - zBot;
      const p1 = at(zTop - 0.25 * len); // entrada no terço superior (face profunda)
      const p2 = at(zTop - 0.38 * len); // emergência no bordo posterior
      const pts: Vec3[] = [];
      const ijTop = ij.length ? ij.filter((p) => p[2] > zTop - 0.15 * len) : [];
      if (ijTop.length) {
        const c = ijTop.reduce((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]] as Vec3, [0, 0, 0] as Vec3).map((x) => x / ijTop.length) as Vec3;
        pts.push([c[0] + lat * 4, c[1] + 6, c[2]]); // lateral/posterior à VJI
      }
      pts.push([p1.c[0] - lat * 4, p1.c[1], p1.c[2]]); // face profunda do ECM
      pts.push([p2.post[0], p2.post[1] + 3, p2.post[2]]); // bordo posterior
      // nível V: posterior e inferiormente até ao trapézio (ou 40 mm)
      const trap = byName(new RegExp(`trapézio ${side}`, 'i')).filter((p) => p[2] < p2.post[2] && p[2] > p2.post[2] - 60);
      if (trap.length) {
        const ant = trap.reduce((a, p) => (p[1] < a[1] ? p : a));
        pts.push([ant[0], ant[1] - 2, ant[2]]);
      } else pts.push([p2.post[0] + lat * 8, p2.post[1] + 25, p2.post[2] - 30]);
      if (pts.every(sideOk))
        out.push({ name: `Nervo espinhal acessório ${side}. (trajeto estimado)`, points: pts, note: 'Estimado a partir do ECM, VJI e trapézio; variação anatómica frequente.' });
    }
    // ---- marginal mandibular
    const mand = byName(/^mandíbula$/i).filter(sideOk);
    if (mand.length > 50) {
      const ys = mand.map((p) => p[1]);
      const yPost = Math.max(...ys);
      const pts: Vec3[] = [];
      for (let y = yPost - 4; y > yPost - 45; y -= 6) {
        const col = mand.filter((p) => Math.abs(p[1] - y) < 2);
        if (col.length < 3) continue;
        const low = col.reduce((a, p) => (p[2] < a[2] ? p : a));
        const outer = col.filter((p) => p[2] < low[2] + 6).reduce((a, p) => (lat * p[0] > lat * a[0] ? p : a));
        pts.push([outer[0] + lat * 3, y, low[2] - 6]); // ~6 mm abaixo do bordo, na face lateral
      }
      if (pts.length >= 3)
        out.push({ name: `Ramo marginal mandibular ${side}. (trajeto estimado)`, points: pts, note: 'Zona de risco até 1–2 cm abaixo do bordo inferior da mandíbula, sobretudo posterior aos vasos faciais.' });
    }
  }
  return out;
}

/** Labels de ar/ar interno não fazem parte de "tecido" para margens. */
export const NON_TISSUE = new Set([LABEL_NONE, LABEL_AIR]);
