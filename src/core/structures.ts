/**
 * Estruturas anatómicas nomeadas (vasos, nervos, glândulas, tumor…), guardadas num volume próprio
 * (um id 1..MAX_STRUCTURES por voxel), independente dos planos de tecido.
 */
import * as nifti from 'nifti-reader-js';
import type { Diff } from './edits';
import type { Dims, Vec3, Volume } from './volume';

export const MAX_STRUCTURES = 150;
/** Código da cor de estrutura nos vértices da superfície corporal (tecidos usam 1..6). */
export const STRUCT_CODE_OFFSET = 100;

export interface StructureDef {
  id: number;
  name: string;
  color: string;
  visible: boolean;
  opacity: number;
  /** Estrutura crítica: preservada na dissecção e com alertas de proximidade. */
  critical: boolean;
  /** Margem de segurança (mm) para alerta de proximidade. */
  marginMm: number;
  source: string;
}

// ---------------------------------------------------------------- nomes (TotalSegmentator → PT)
const PT: Record<string, string> = {
  common_carotid_artery: 'Artéria carótida comum',
  internal_carotid_artery: 'Artéria carótida interna',
  external_carotid_artery: 'Artéria carótida externa',
  carotid_artery: 'Artéria carótida',
  internal_jugular_vein: 'Veia jugular interna',
  jugular_vein: 'Veia jugular',
  vertebral_artery: 'Artéria vertebral',
  subclavian_artery: 'Artéria subclávia',
  brachiocephalic_vein: 'Veia braquiocefálica',
  brachiocephalic_trunk: 'Tronco braquiocefálico',
  spinal_cord: 'Medula espinhal',
  brachial_plexus: 'Plexo braquial',
  optic_nerve: 'Nervo ótico',
  facial_nerve: 'Nervo facial',
  vagus_nerve: 'Nervo vago',
  hypoglossal_nerve: 'Nervo hipoglosso',
  parotid_gland: 'Glândula parótida',
  submandibular_gland: 'Glândula submandibular',
  thyroid_gland: 'Glândula tiroide',
  thyroid: 'Glândula tiroide',
  thyroid_cartilage: 'Cartilagem tiroide',
  cricoid_cartilage: 'Cartilagem cricoide',
  hyoid: 'Osso hioide',
  mandible: 'Mandíbula',
  skull: 'Crânio',
  teeth_lower: 'Dentes inferiores',
  teeth_upper: 'Dentes superiores',
  sternocleidomastoid: 'Músculo esternocleidomastoideu',
  masseter: 'Músculo masséter',
  temporalis: 'Músculo temporal',
  platysma: 'Platisma',
  digastric: 'Músculo digástrico',
  trapezius: 'Músculo trapézio',
  trachea: 'Traqueia',
  esophagus: 'Esófago',
  larynx_air: 'Via aérea laríngea',
  eye: 'Globo ocular',
  tumor: 'Tumor',
  lymph_node: 'Gânglio linfático',
  // craniofacial
  head: 'Cabeça (contorno)',
  sinus_maxillary: 'Seio maxilar',
  sinus_frontal: 'Seio frontal',
  // glândulas e cavidades
  eye_lens: 'Cristalino',
  nasopharynx: 'Nasofaringe',
  oropharynx: 'Orofaringe',
  hypopharynx: 'Hipofaringe',
  nasal_cavity: 'Fossa nasal',
  auditory_canal: 'Canal auditivo',
  soft_palate: 'Palato mole',
  hard_palate: 'Palato duro',
  // ossos e vasos
  zygomatic_arch: 'Arcada zigomática',
  styloid_process: 'Apófise estiloide',
  // músculos da cabeça
  lateral_pterygoid: 'Músculo pterigoide lateral',
  medial_pterygoid: 'Músculo pterigoide medial',
  tongue: 'Língua',
  // músculos do pescoço
  superior_pharyngeal_constrictor: 'Constritor superior da faringe',
  middle_pharyngeal_constrictor: 'Constritor médio da faringe',
  inferior_pharyngeal_constrictor: 'Constritor inferior da faringe',
  levator_scapulae: 'Músculo elevador da escápula',
  anterior_scalene: 'Músculo escaleno anterior',
  middle_scalene: 'Músculo escaleno médio',
  posterior_scalene: 'Músculo escaleno posterior',
  sterno_thyroid: 'Músculo esternotiroideu',
  thyrohyoid: 'Músculo tiro-hioideu',
  prevertebral: 'Músculos pré-vertebrais',
  // TotalSegmentator "total"
  subclavian_vein: 'Veia subclávia',
  superior_vena_cava: 'Veia cava superior',
  aorta: 'Aorta',
  clavicula: 'Clavícula',
  autochthon: 'Músculos paravertebrais',
  brain: 'Encéfalo',
  // dentes (ToothFairy3)
  inferior_alveolar_canal: 'Canal alveolar inferior (nervo)',
  mandibular_incisive_canal: 'Canal incisivo mandibular',
  lingual_canal: 'Canal lingual',
  implant: 'Implante dentário',
  crown: 'Coroa dentária',
  bridge: 'Ponte dentária',
  teeth_q1: 'Dentes 1.º quadrante (sup. dto.)',
  teeth_q2: 'Dentes 2.º quadrante (sup. esq.)',
  teeth_q3: 'Dentes 3.º quadrante (inf. esq.)',
  teeth_q4: 'Dentes 4.º quadrante (inf. dto.)',
};
const CRITICAL_KEYS = ['carotid', 'jugular', 'vertebral_artery', 'subclavian', 'brachiocephalic', 'nerve', 'spinal_cord', 'plexus', 'optic', 'alveolar_canal', 'vena_cava', 'aorta'];

export function prettyName(raw: string): { name: string; critical: boolean } {
  let base = raw.replace(/\.nii(\.gz)?$/i, '').replace(/^.*[\\/]/, '').toLowerCase();
  let side = '';
  const m = base.match(/_(left|right|l|r)$/);
  const pre = base.match(/^(left|right)_/);
  if (m) {
    side = m[1].startsWith('l') ? ' esq.' : ' dta.';
    base = base.slice(0, -m[0].length);
  } else if (pre) {
    side = pre[1] === 'left' ? ' esq.' : ' dta.';
    base = base.slice(pre[0].length);
  }
  base = base.replace(/_fdi\d+$/, '');
  const critical = CRITICAL_KEYS.some((k) => base.includes(k));
  let name = PT[base];
  if (!name) {
    const vert = base.match(/^vertebrae_([ct]\d+)$/);
    name = vert ? `Vértebra ${vert[1].toUpperCase()}` : base.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  }
  return { name: name + side, critical };
}

const PALETTE = ['#e53935', '#1e88e5', '#8e24aa', '#fdd835', '#43a047', '#fb8c00', '#00acc1', '#d81b60', '#6d4c41', '#c0ca33', '#5e35b1', '#00897b'];
export function defaultColor(name: string, idx: number): string {
  const n = name.toLowerCase();
  if (n.includes('artéria') || n.includes('carót') || n.includes('arter')) return '#e53935';
  if (n.includes('veia') || n.includes('jugular') || n.includes('vein')) return '#1e63c8';
  if (n.includes('nervo') || n.includes('medula') || n.includes('plexo')) return '#ffeb3b';
  if (n.includes('tumor')) return '#9c27b0';
  if (n.includes('adenopatia')) return '#c026d3';
  if (n.includes('glând')) return '#ff9800';
  if (n.includes('tronco braquiocef') || n.includes('aorta') || n.includes('subclávia')) return '#e53935';
  if (n.includes('canal alveolar') || n.includes('canal incisivo') || n.includes('canal lingual')) return '#ffeb3b';
  // músculos: tons de vermelho-acastanhado (as artérias ficam com o vermelho puro)
  if (/músculo|platisma|constritor|língua|escaleno|pré-vertebra|paravertebra/.test(n)) return ['#b5654f', '#9e5a48', '#c47a62', '#8f4f3f'][idx % 4];
  // osso, cartilagem e dentes
  if (/osso|cartilagem|mandíbula|vértebra|clavícula|crânio|dente|arcada|apófise|implante|coroa|ponte/.test(n)) return ['#e9dcc0', '#d9c9a3', '#f2e8d2'][idx % 3];
  // vias aéreas, cavidades e seios
  if (/faringe|fossa|seio|via aérea|traqueia|canal auditivo|palato/.test(n)) return '#7dd3fc';
  if (/esófago/.test(n)) return '#f4a6a6';
  if (/olho|globo|cristalino/.test(n)) return '#e0f2fe';
  return PALETTE[idx % PALETTE.length];
}

// ---------------------------------------------------------------- crescimento de região

export interface GrowOptions {
  lo: number;
  hi: number;
  /** Raio máximo a partir da semente (mm). */
  maxRadiusMm: number;
  /** Não crescer para voxels já atribuídos a outra estrutura. */
  occupied?: Uint8Array;
  maxVoxels?: number;
}

/** Crescimento de região (6-conexo) a partir de uma semente, por intervalo de intensidade. */
export function regionGrow(vol: Volume, seed: Vec3, o: GrowOptions): Int32Array {
  const [nx, ny, nz] = vol.dims;
  const sl = nx * ny;
  const si = Math.round(seed[0]), sj = Math.round(seed[1]), sk = Math.round(seed[2]);
  if (si < 0 || sj < 0 || sk < 0 || si >= nx || sj >= ny || sk >= nz) return new Int32Array(0);
  const r2 = (o.maxRadiusMm / vol.spacing[0]) ** 2;
  const maxV = o.maxVoxels ?? 3_000_000;
  const visited = new Uint8Array(nx * ny * nz);
  const queue = new Int32Array(Math.min(nx * ny * nz, maxV + 7));
  let head = 0, tail = 0;
  const ok = (p: number, i: number, j: number, k: number) => {
    if (visited[p]) return false;
    visited[p] = 1;
    const v = vol.data[p];
    if (v < o.lo || v > o.hi) return false;
    if (o.occupied && o.occupied[p]) return false;
    const di = i - si, dj = j - sj, dk = k - sk;
    return di * di + dj * dj + dk * dk <= r2;
  };
  const s = si + nx * (sj + ny * sk);
  if (!ok(s, si, sj, sk)) return new Int32Array(0);
  queue[tail++] = s;
  while (head < tail && tail < maxV) {
    const p = queue[head++];
    const i = p % nx, j = ((p - i) / nx) % ny, k = Math.floor(p / sl);
    if (i > 0 && ok(p - 1, i - 1, j, k)) queue[tail++] = p - 1;
    if (i < nx - 1 && ok(p + 1, i + 1, j, k)) queue[tail++] = p + 1;
    if (j > 0 && ok(p - nx, i, j - 1, k)) queue[tail++] = p - nx;
    if (j < ny - 1 && ok(p + nx, i, j + 1, k)) queue[tail++] = p + nx;
    if (k > 0 && ok(p - sl, i, j, k - 1)) queue[tail++] = p - sl;
    if (k < nz - 1 && ok(p + sl, i, j, k + 1)) queue[tail++] = p + sl;
  }
  return queue.slice(0, tail);
}

/** Média das intensidades numa vizinhança 3×3×3 (para sugerir o intervalo do crescimento). */
export function seedStats(vol: Volume, seed: Vec3): { mean: number; sd: number } {
  const [nx, ny, nz] = vol.dims;
  let s = 0, s2 = 0, n = 0;
  for (let dk = -1; dk <= 1; dk++)
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        const i = Math.round(seed[0]) + di, j = Math.round(seed[1]) + dj, k = Math.round(seed[2]) + dk;
        if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
        const v = vol.data[i + nx * (j + ny * k)];
        s += v;
        s2 += v * v;
        n++;
      }
  const mean = s / Math.max(1, n);
  return { mean, sd: Math.sqrt(Math.max(0, s2 / Math.max(1, n) - mean * mean)) };
}

// ---------------------------------------------------------------- distância às estruturas críticas

/**
 * Transformada de distância (chanfro 3×3×3, mm) a partir dos voxels das estruturas críticas,
 * propagando também o id da estrutura mais próxima. Distâncias limitadas a maxMm.
 */
export function criticalDistance(
  structs: Uint8Array,
  critical: Set<number>,
  dims: Dims,
  spacing: Vec3,
  maxMm = 40,
): { dist: Float32Array; nearest: Uint8Array } {
  const [nx, ny, nz] = dims;
  const n = nx * ny * nz;
  const dist = new Float32Array(n).fill(1e9);
  const nearest = new Uint8Array(n);
  for (let i = 0; i < n; i++)
    if (structs[i] && critical.has(structs[i])) {
      dist[i] = 0;
      nearest[i] = structs[i];
    }
  const offs: { dx: number; dy: number; dz: number; w: number; o: number }[] = [];
  for (let dz = -1; dz <= 0; dz++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (dz === 0 && (dy > 0 || (dy === 0 && dx >= 0))) continue;
        offs.push({ dx, dy, dz, w: Math.hypot(dx * spacing[0], dy * spacing[1], dz * spacing[2]), o: dx + nx * (dy + ny * dz) });
      }
  let p = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, p++) {
        let best = dist[p];
        if (best === 0) continue;
        let bid = nearest[p];
        for (const f of offs) {
          const ii = i + f.dx, jj = j + f.dy, kk = k + f.dz;
          if (ii < 0 || ii >= nx || jj < 0 || jj >= ny || kk < 0) continue;
          const c = dist[p + f.o] + f.w;
          if (c < best) {
            best = c;
            bid = nearest[p + f.o];
          }
        }
        dist[p] = best;
        nearest[p] = bid;
      }
  p = n - 1;
  for (let k = nz - 1; k >= 0; k--)
    for (let j = ny - 1; j >= 0; j--)
      for (let i = nx - 1; i >= 0; i--, p--) {
        let best = dist[p];
        if (best === 0) continue;
        let bid = nearest[p];
        for (const f of offs) {
          const ii = i - f.dx, jj = j - f.dy, kk = k - f.dz;
          if (ii < 0 || ii >= nx || jj < 0 || jj >= ny || kk >= nz) continue;
          const c = dist[p - f.o] + f.w;
          if (c < best) {
            best = c;
            bid = nearest[p - f.o];
          }
        }
        dist[p] = best;
        nearest[p] = bid;
      }
  for (let i = 0; i < n; i++)
    if (dist[i] > maxMm) {
      dist[i] = maxMm;
      nearest[i] = 0;
    }
  return { dist, nearest };
}

export interface StructureAlert {
  id: number;
  name: string;
  /** Volume da estrutura removido/lesado (mm³). */
  injuredMm3: number;
  /** Distância mínima entre a zona operada e a estrutura (mm). */
  minDistMm: number;
  severity: 'lesão' | 'margem';
}

/**
 * Avalia uma operação: estruturas críticas atingidas e estruturas a menos da margem de segurança.
 */
export function assessDiff(
  d: Diff,
  structs: Uint8Array,
  cd: { dist: Float32Array; nearest: Uint8Array } | null,
  defs: StructureDef[],
  voxelMm3: number,
): StructureAlert[] {
  const byId = new Map(defs.map((s) => [s.id, s]));
  const injured = new Map<number, number>();
  const minDist = new Map<number, number>();
  for (let q = 0; q < d.indices.length; q++) {
    if (d.after[q] !== 0) continue; // só remoções
    const idx = d.indices[q];
    const sid = structs[idx];
    if (sid && byId.get(sid)?.critical) injured.set(sid, (injured.get(sid) ?? 0) + 1);
    if (cd) {
      const nid = cd.nearest[idx];
      if (nid) minDist.set(nid, Math.min(minDist.get(nid) ?? Infinity, cd.dist[idx]));
    }
  }
  const alerts: StructureAlert[] = [];
  for (const [id, n] of injured) {
    const s = byId.get(id)!;
    alerts.push({ id, name: s.name, injuredMm3: n * voxelMm3, minDistMm: 0, severity: 'lesão' });
  }
  for (const [id, dmm] of minDist) {
    if (injured.has(id)) continue;
    const s = byId.get(id);
    if (s?.critical && dmm < s.marginMm) alerts.push({ id, name: s.name, injuredMm3: 0, minDistMm: dmm, severity: 'margem' });
  }
  return alerts.sort((a, b) => (a.severity === b.severity ? a.minDistMm - b.minDistMm : a.severity === 'lesão' ? -1 : 1));
}

// ---------------------------------------------------------------- NIfTI

/**
 * Lê um NIfTI (.nii / .nii.gz) e reamostra-o (vizinho mais próximo) para a grelha de trabalho LPS.
 * Devolve os valores inteiros > 0 encontrados (máscara binária → valor 1).
 */
export function readNiftiToGrid(buf: ArrayBuffer, grid: Pick<Volume, 'dims' | 'spacing' | 'origin'>): { values: Uint16Array; maxLabel: number } {
  let data: ArrayBuffer = buf;
  if (nifti.isCompressed(data)) data = nifti.decompress(data) as ArrayBuffer;
  if (!nifti.isNIFTI(data)) throw new Error('Ficheiro não é NIfTI.');
  const h = nifti.readHeader(data)!;
  const img = nifti.readImage(h, data);
  const [, ni, nj, nk] = h.dims;
  const dt = h.datatypeCode;
  let src: ArrayLike<number>;
  switch (dt) {
    case 2: src = new Uint8Array(img); break;
    case 4: src = new Int16Array(img); break;
    case 8: src = new Int32Array(img); break;
    case 16: src = new Float32Array(img); break;
    case 64: src = new Float64Array(img); break;
    case 256: src = new Int8Array(img); break;
    case 512: src = new Uint16Array(img); break;
    case 768: src = new Uint32Array(img); break;
    default: throw new Error(`Tipo de dados NIfTI ${dt} não suportado.`);
  }
  // afim voxel → RAS (mm)
  let A: number[][];
  if (h.sform_code > 0) A = h.affine;
  else if (h.qform_code > 0) A = h.getQformMat();
  else A = [[h.pixDims[1], 0, 0, 0], [0, h.pixDims[2], 0, 0], [0, 0, h.pixDims[3], 0], [0, 0, 0, 1]];
  const inv = invert4(A);
  const [nx, ny, nz] = grid.dims;
  const out = new Uint16Array(nx * ny * nz);
  let maxLabel = 0;
  let p = 0;
  for (let k = 0; k < nz; k++) {
    const z = grid.origin[2] + k * grid.spacing[2];
    for (let j = 0; j < ny; j++) {
      // LPS → RAS
      const yR = -(grid.origin[1] + j * grid.spacing[1]);
      for (let i = 0; i < nx; i++, p++) {
        const xR = -(grid.origin[0] + i * grid.spacing[0]);
        const vi = Math.round(inv[0][0] * xR + inv[0][1] * yR + inv[0][2] * z + inv[0][3]);
        const vj = Math.round(inv[1][0] * xR + inv[1][1] * yR + inv[1][2] * z + inv[1][3]);
        const vk = Math.round(inv[2][0] * xR + inv[2][1] * yR + inv[2][2] * z + inv[2][3]);
        if (vi < 0 || vj < 0 || vk < 0 || vi >= ni || vj >= nj || vk >= nk) continue;
        const v = Math.round(src[vi + ni * (vj + nj * vk)]);
        if (v > 0) {
          out[p] = v;
          if (v > maxLabel) maxLabel = v;
        }
      }
    }
  }
  return { values: out, maxLabel };
}

function invert4(m: number[][]): number[][] {
  const a = m.flat();
  const inv = new Array(16);
  inv[0] = a[5] * a[10] * a[15] - a[5] * a[11] * a[14] - a[9] * a[6] * a[15] + a[9] * a[7] * a[14] + a[13] * a[6] * a[11] - a[13] * a[7] * a[10];
  inv[4] = -a[4] * a[10] * a[15] + a[4] * a[11] * a[14] + a[8] * a[6] * a[15] - a[8] * a[7] * a[14] - a[12] * a[6] * a[11] + a[12] * a[7] * a[10];
  inv[8] = a[4] * a[9] * a[15] - a[4] * a[11] * a[13] - a[8] * a[5] * a[15] + a[8] * a[7] * a[13] + a[12] * a[5] * a[11] - a[12] * a[7] * a[9];
  inv[12] = -a[4] * a[9] * a[14] + a[4] * a[10] * a[13] + a[8] * a[5] * a[14] - a[8] * a[6] * a[13] - a[12] * a[5] * a[10] + a[12] * a[6] * a[9];
  inv[1] = -a[1] * a[10] * a[15] + a[1] * a[11] * a[14] + a[9] * a[2] * a[15] - a[9] * a[3] * a[14] - a[13] * a[2] * a[11] + a[13] * a[3] * a[10];
  inv[5] = a[0] * a[10] * a[15] - a[0] * a[11] * a[14] - a[8] * a[2] * a[15] + a[8] * a[3] * a[14] + a[12] * a[2] * a[11] - a[12] * a[3] * a[10];
  inv[9] = -a[0] * a[9] * a[15] + a[0] * a[11] * a[13] + a[8] * a[1] * a[15] - a[8] * a[3] * a[13] - a[12] * a[1] * a[11] + a[12] * a[3] * a[9];
  inv[13] = a[0] * a[9] * a[14] - a[0] * a[10] * a[13] - a[8] * a[1] * a[14] + a[8] * a[2] * a[13] + a[12] * a[1] * a[10] - a[12] * a[2] * a[9];
  inv[2] = a[1] * a[6] * a[15] - a[1] * a[7] * a[14] - a[5] * a[2] * a[15] + a[5] * a[3] * a[14] + a[13] * a[2] * a[7] - a[13] * a[3] * a[6];
  inv[6] = -a[0] * a[6] * a[15] + a[0] * a[7] * a[14] + a[4] * a[2] * a[15] - a[4] * a[3] * a[14] - a[12] * a[2] * a[7] + a[12] * a[3] * a[6];
  inv[10] = a[0] * a[5] * a[15] - a[0] * a[7] * a[13] - a[4] * a[1] * a[15] + a[4] * a[3] * a[13] + a[12] * a[1] * a[7] - a[12] * a[3] * a[5];
  inv[14] = -a[0] * a[5] * a[14] + a[0] * a[6] * a[13] + a[4] * a[1] * a[14] - a[4] * a[2] * a[13] - a[12] * a[1] * a[6] + a[12] * a[2] * a[5];
  inv[3] = -a[1] * a[6] * a[11] + a[1] * a[7] * a[10] + a[5] * a[2] * a[11] - a[5] * a[3] * a[10] - a[9] * a[2] * a[7] + a[9] * a[3] * a[6];
  inv[7] = a[0] * a[6] * a[11] - a[0] * a[7] * a[10] - a[4] * a[2] * a[11] + a[4] * a[3] * a[10] + a[8] * a[2] * a[7] - a[8] * a[3] * a[6];
  inv[11] = -a[0] * a[5] * a[11] + a[0] * a[7] * a[9] + a[4] * a[1] * a[11] - a[4] * a[3] * a[9] - a[8] * a[1] * a[7] + a[8] * a[3] * a[5];
  inv[15] = a[0] * a[5] * a[10] - a[0] * a[6] * a[9] - a[4] * a[1] * a[10] + a[4] * a[2] * a[9] + a[8] * a[1] * a[6] - a[8] * a[2] * a[5];
  const det = a[0] * inv[0] + a[1] * inv[4] + a[2] * inv[8] + a[3] * inv[12];
  if (Math.abs(det) < 1e-12) throw new Error('Matriz afim NIfTI singular.');
  const r: number[][] = [[], [], [], []];
  for (let i = 0; i < 16; i++) r[Math.floor(i / 4)][i % 4] = inv[i] / det;
  return r;
}
