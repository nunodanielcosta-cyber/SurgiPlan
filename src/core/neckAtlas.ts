/**
 * Modelo anatómico do pescoço ajustado ao doente («Modelo»).
 *
 * Lógica: um atlas anatómico de referência (adulto médio; nervos, artérias, veias, músculos, glândulas,
 * paratiroides, cartilagens) é deformado para o doente por marcos encontrados na TAC (thin-plate spline).
 * A imagem manda: o que a TAC/IA mostra (carótidas, jugulares, ECM, tiroide, glândulas, cartilagens, traqueia)
 * substitui o atlas e ancora o resto; os nervos invisíveis são colocados pelas suas relações com essas
 * estruturas (ex.: o vago atrás, entre a carótida e a jugular; o recorrente no sulco traqueoesofágico).
 * Cada estrutura inferida tem uma incerteza (mm) que cresce com a distância às âncoras.
 * Nada aqui altera o volume de etiquetas: o modelo é uma camada à parte.
 *
 * Coordenadas canónicas: LPS (x+ = esquerda do doente, y+ = posterior, z+ = cranial), origem no centro do
 * corpo do hioide, em mm.
 */
import type { MeshData } from './surfaceNets';
import type { Vec3, Volume } from './volume';
import { LABEL_AIR, LABEL_BONE, LABEL_NONE } from './labels';
import { PointIndex, boundary, posOf, trackTrachea, type Lumen2D } from './hnCommon';

// ---------------------------------------------------------------- vetores
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const dist = (a: Vec3, b: Vec3) => len(sub(a, b));
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const norm = (a: Vec3): Vec3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// ---------------------------------------------------------------- thin-plate spline 3D
export interface Warp {
  apply(p: Vec3): Vec3;
  kind: 'tps' | 'translação';
}

/** Resolve A·X = B (A n×n, B n×m) por eliminação de Gauss com pivô parcial. */
function solve(A: number[][], B: number[][]): number[][] {
  const n = A.length, m = B[0].length;
  const M = A.map((r, i) => [...r, ...B[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c];
    if (Math.abs(d) < 1e-12) throw new Error('sistema singular');
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      if (!f) continue;
      for (let k = c; k < n + m; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r.slice(n).map((v) => v / M[i][i]));
}

/**
 * Thin-plate spline (núcleo U(r) = r, biarmónico em 3D) de `src` para `dst`. Com `lambda` > 0 suaviza (não
 * interpola exatamente). Com menos de 5 pares usa só a translação média.
 */
export function fitWarp(src: Vec3[], dst: Vec3[], lambda = 0): Warp {
  const n = src.length;
  if (n < 5) {
    const t: Vec3 = n ? mul(src.reduce((a, s, i) => add(a, sub(dst[i], s)), [0, 0, 0] as Vec3), 1 / n) : [0, 0, 0];
    return { kind: 'translação', apply: (p) => add(p, t) };
  }
  const N = n + 4;
  const A: number[][] = Array.from({ length: N }, () => new Array(N).fill(0));
  const B: number[][] = Array.from({ length: N }, () => [0, 0, 0]);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) A[i][j] = i === j ? lambda : dist(src[i], src[j]);
    const row = [1, ...src[i]];
    for (let k = 0; k < 4; k++) {
      A[i][n + k] = row[k];
      A[n + k][i] = row[k];
    }
    B[i] = [...dst[i]];
  }
  const X = solve(A, B);
  const w = X.slice(0, n), a = X.slice(n);
  return {
    kind: 'tps',
    apply: (p) => {
      const out: Vec3 = [a[0][0] + a[1][0] * p[0] + a[2][0] * p[1] + a[3][0] * p[2], a[0][1] + a[1][1] * p[0] + a[2][1] * p[1] + a[3][1] * p[2], a[0][2] + a[1][2] * p[0] + a[2][2] * p[1] + a[3][2] * p[2]];
      for (let i = 0; i < n; i++) {
        const u = dist(p, src[i]);
        out[0] += w[i][0] * u;
        out[1] += w[i][1] * u;
        out[2] += w[i][2] * u;
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------- marcos
export type LandmarkKey =
  | 'Me' | 'GoR' | 'GoL' | 'Hy' | 'TN' | 'Cr' | 'SN'
  | 'PVgo' | 'PVhy' | 'PVcr' | 'PVlow' | 'TrCr' | 'TrLow'
  | 'SkAntHy' | 'SkLatHyR' | 'SkLatHyL' | 'SkAntCr' | 'SkLatCrR' | 'SkLatCrL';

export const LANDMARKS: { key: LandmarkKey; name: string; canon: Vec3; manual: boolean }[] = [
  { key: 'Me', name: 'Mento (ponto mais baixo da sínfise)', canon: [0, -38, 34], manual: true },
  { key: 'GoR', name: 'Gónio dto. (ângulo da mandíbula)', canon: [-46, 28, 26], manual: true },
  { key: 'GoL', name: 'Gónio esq. (ângulo da mandíbula)', canon: [46, 28, 26], manual: true },
  { key: 'Hy', name: 'Corpo do hioide', canon: [0, 0, 0], manual: true },
  { key: 'TN', name: 'Incisura da cartilagem tiroide', canon: [0, -4, -16], manual: true },
  { key: 'Cr', name: 'Arco anterior da cricoide', canon: [0, 4, -40], manual: true },
  { key: 'SN', name: 'Incisura jugular do esterno', canon: [0, 2, -104], manual: true },
  { key: 'PVgo', name: 'Coluna (face anterior) ao nível do gónio', canon: [0, 38, 26], manual: false },
  { key: 'PVhy', name: 'Coluna (face anterior) ao nível do hioide', canon: [0, 36, 0], manual: false },
  { key: 'PVcr', name: 'Coluna (face anterior) ao nível da cricoide', canon: [0, 42, -40], manual: false },
  { key: 'PVlow', name: 'Coluna (face anterior) 5 cm abaixo da cricoide', canon: [0, 50, -90], manual: false },
  { key: 'TrCr', name: 'Traqueia sob a cricoide', canon: [0, 14, -44], manual: false },
  { key: 'TrLow', name: 'Traqueia 5 cm abaixo da cricoide', canon: [0, 22, -90], manual: false },
  { key: 'SkAntHy', name: 'Pele anterior ao nível do hioide', canon: [0, -16, 0], manual: false },
  { key: 'SkLatHyR', name: 'Pele lateral dta. ao nível do hioide', canon: [-60, 42, 0], manual: false },
  { key: 'SkLatHyL', name: 'Pele lateral esq. ao nível do hioide', canon: [60, 42, 0], manual: false },
  { key: 'SkAntCr', name: 'Pele anterior ao nível da cricoide', canon: [0, -8, -40], manual: false },
  { key: 'SkLatCrR', name: 'Pele lateral dta. ao nível da cricoide', canon: [-56, 42, -40], manual: false },
  { key: 'SkLatCrL', name: 'Pele lateral esq. ao nível da cricoide', canon: [56, 42, -40], manual: false },
];

// ---------------------------------------------------------------- atlas canónico
export type Kind = 'nervo' | 'artéria' | 'veia' | 'músculo' | 'glândula' | 'paratiroide' | 'cartilagem' | 'víscera';
export type Source = 'imagem' | 'relação' | 'atlas';
type Side = -1 | 0 | 1; // −1 dta., +1 esq.

interface AtlasDef {
  id: string;
  name: string;
  kind: Kind;
  side: Side;
  critical: boolean;
  color: string;
  /** incerteza base (mm) depois do ajuste por marcos */
  sigma0: number;
  tube?: { pts: Vec3[]; r: number[] };
  ellipsoid?: { c: Vec3; r: Vec3 };
  /** profundidade alvo sob a pele (mm), para estruturas superficiais */
  skinDepth?: number;
  note?: string;
}

const COL: Record<Kind, string> = {
  nervo: '#ffd60a', artéria: '#e53935', veia: '#3c6fd8', músculo: '#b5654a', glândula: '#c98bd8',
  paratiroide: '#ff9800', cartilagem: '#bfe3de', víscera: '#e8a0a0',
};
const SIDE_NAME = (s: Side) => (s < 0 ? ' dta.' : s > 0 ? ' esq.' : '');
const rs = (n: number, ...r: number[]) => (r.length === 1 ? new Array(n).fill(r[0]) : r);

function atlasDefs(): AtlasDef[] {
  const out: AtlasDef[] = [];
  const both = (f: (s: 1 | -1) => Omit<AtlasDef, 'side' | 'color'> & { color?: string }) => {
    for (const s of [-1, 1] as const) {
      const d = f(s);
      out.push({ ...d, id: `${d.id}:${s < 0 ? 'R' : 'L'}`, name: d.name + SIDE_NAME(s), side: s, color: d.color ?? COL[d.kind] });
    }
  };
  const one = (d: Omit<AtlasDef, 'side' | 'color'> & { color?: string }) => out.push({ ...d, side: 0, color: d.color ?? COL[d.kind] });
  const T = (pts: Vec3[], ...r: number[]) => ({ pts, r: rs(pts.length, ...r) });

  // ----- artérias
  both((s) => ({ id: 'cca', name: 'Artéria carótida comum', kind: 'artéria', critical: true, sigma0: 4, tube: T([[s * 20, 26, -105], [s * 22, 24, -80], [s * 24, 22, -50], [s * 25, 22, -25], [s * 26, 23, -6]], 3.6) }));
  both((s) => ({ id: 'ica', name: 'Artéria carótida interna', kind: 'artéria', critical: true, sigma0: 4, tube: T([[s * 26, 23, -6], [s * 28, 28, 8], [s * 30, 34, 25], [s * 31, 40, 45], [s * 30, 44, 62]], 2.8) }));
  both((s) => ({ id: 'eca', name: 'Artéria carótida externa', kind: 'artéria', critical: false, sigma0: 4, tube: T([[s * 26, 23, -6], [s * 26, 18, 6], [s * 29, 16, 20], [s * 33, 18, 36], [s * 38, 22, 52]], 2.2) }));
  both((s) => ({ id: 'sta', name: 'Artéria tiroideia superior', kind: 'artéria', critical: false, sigma0: 5, tube: T([[s * 26, 19, -2], [s * 24, 12, -6], [s * 20, 6, -14], [s * 17, 6, -28], [s * 16, 8, -38]], 1.1) }));
  both((s) => ({ id: 'lingA', name: 'Artéria lingual', kind: 'artéria', critical: false, sigma0: 5, tube: T([[s * 27, 17, 3], [s * 24, 10, 7], [s * 19, 0, 8], [s * 14, -12, 10], [s * 10, -26, 14]], 1.2) }));
  both((s) => ({ id: 'facA', name: 'Artéria facial', kind: 'artéria', critical: false, sigma0: 5, tube: T([[s * 29, 17, 9], [s * 30, 8, 16], [s * 32, -4, 20], [s * 38, -14, 26], [s * 42, -20, 34], [s * 38, -32, 52]], 1.3) }));
  both((s) => ({ id: 'occA', name: 'Artéria occipital', kind: 'artéria', critical: false, sigma0: 6, tube: T([[s * 30, 24, 14], [s * 34, 34, 26], [s * 42, 48, 36], [s * 48, 62, 42]], 1.2) }));
  both((s) => ({ id: 'ita', name: 'Artéria tiroideia inferior', kind: 'artéria', critical: false, sigma0: 6, tube: T([[s * 32, 34, -95], [s * 30, 34, -75], [s * 27, 30, -62], [s * 21, 24, -58], [s * 17, 20, -56]], 1.2), note: 'Relação variável com o recorrente (à frente, atrás ou entre ramos).' }));
  both((s) => ({ id: 'vert', name: 'Artéria vertebral', kind: 'artéria', critical: true, sigma0: 4, tube: T([[s * 22, 48, -105], [s * 21, 46, -60], [s * 21, 44, -20], [s * 22, 44, 10], [s * 26, 46, 40]], 1.8) }));
  // ----- veias
  both((s) => ({ id: 'ijv', name: 'Veia jugular interna', kind: 'veia', critical: true, sigma0: 5, tube: T([[s * 36, 46, 62], [s * 35, 36, 40], [s * 34, 30, 20], [s * 33, 28, 0], [s * 32, 26, -40], [s * 28, 24, -80], [s * 24, 22, -105]], s < 0 ? 6.5 : 5.5) }));
  both((s) => ({ id: 'ejv', name: 'Veia jugular externa', kind: 'veia', critical: false, sigma0: 6, skinDepth: 4, tube: T([[s * 46, 26, 30], [s * 48, 32, 0], [s * 50, 36, -40], [s * 48, 40, -80], [s * 44, 40, -100]], 2.5) }));
  both((s) => ({ id: 'ajv', name: 'Veia jugular anterior', kind: 'veia', critical: false, sigma0: 7, skinDepth: 4, tube: T([[s * 8, -24, 14], [s * 8, -16, -10], [s * 9, -6, -50], [s * 12, 4, -95]], 1.5) }));
  both((s) => ({ id: 'cfv', name: 'Tronco tirolinguofacial', kind: 'veia', critical: false, sigma0: 7, tube: T([[s * 40, -14, 26], [s * 36, -2, 16], [s * 34, 14, 6], [s * 33, 26, 2]], 2.2) }));
  both((s) => ({ id: 'mtv', name: 'Veia tiroideia média', kind: 'veia', critical: false, sigma0: 7, tube: T([[s * 22, 14, -58], [s * 27, 20, -56], [s * 31, 26, -55]], 1.3) }));
  // ----- nervos
  both((s) => ({ id: 'vagus', name: 'Nervo vago', kind: 'nervo', critical: true, sigma0: 4, tube: T([[s * 32, 48, 62], [s * 31, 38, 30], [s * 30, 34, 0], [s * 29, 32, -40], [s * 26, 30, -80], [s * 23, 28, -105]], 1.5) }));
  out.push({ id: 'rln:R', name: 'Nervo laríngeo recorrente dta.', kind: 'nervo', side: -1, critical: true, color: COL.nervo, sigma0: 5, tube: T([[-30, 30, -110], [-22, 28, -95], [-15, 26, -75], [-12, 26, -55], [-11, 25, -44]], 0.9), note: 'Não recorrente em ≈ 0,5–1 % (só à direita, com artéria subclávia aberrante).' });
  out.push({ id: 'rln:L', name: 'Nervo laríngeo recorrente esq.', kind: 'nervo', side: 1, critical: true, color: COL.nervo, sigma0: 5, tube: T([[12, 28, -110], [12, 27, -90], [11, 26, -70], [11, 26, -55], [11, 25, -44]], 0.9) });
  both((s) => ({ id: 'slnExt', name: 'Ramo externo do laríngeo superior', kind: 'nervo', critical: true, sigma0: 6, tube: T([[s * 30, 36, 24], [s * 26, 24, 8], [s * 21, 12, -6], [s * 16, 6, -22], [s * 10, 4, -38]], 0.6), note: 'Junto da artéria tiroideia superior no polo superior (tipos de Cernea).' }));
  both((s) => ({ id: 'slnInt', name: 'Ramo interno do laríngeo superior', kind: 'nervo', critical: false, sigma0: 6, tube: T([[s * 30, 36, 24], [s * 25, 22, 10], [s * 20, 10, 0], [s * 16, 4, -8]], 0.9) }));
  both((s) => ({ id: 'xii', name: 'Nervo hipoglosso', kind: 'nervo', critical: true, sigma0: 5, tube: T([[s * 31, 44, 62], [s * 32, 36, 40], [s * 32, 26, 20], [s * 29, 16, 12], [s * 24, 6, 9], [s * 18, -6, 9], [s * 12, -22, 13]], 1.2) }));
  both((s) => ({ id: 'xi', name: 'Nervo acessório espinhal', kind: 'nervo', critical: true, sigma0: 6, tube: T([[s * 35, 46, 62], [s * 40, 42, 46], [s * 46, 40, 32], [s * 50, 44, 14], [s * 56, 54, -4], [s * 62, 66, -30], [s * 68, 80, -60]], 1.1) }));
  both((s) => ({ id: 'mmn', name: 'Ramo marginal da mandíbula (n. facial)', kind: 'nervo', critical: true, sigma0: 6, tube: T([[s * 48, 24, 32], [s * 46, 12, 20], [s * 44, 0, 20], [s * 42, -14, 26], [s * 36, -28, 34], [s * 26, -40, 40]], 0.8), note: 'Profundo ao platisma; posteriormente pode estar até 1–2 cm abaixo do bordo da mandíbula.' }));
  both((s) => ({ id: 'gan', name: 'Nervo grande auricular', kind: 'nervo', critical: false, sigma0: 6, skinDepth: 6, tube: T([[s * 56, 52, -10], [s * 54, 42, 6], [s * 52, 34, 24], [s * 54, 28, 44], [s * 56, 26, 58]], 1.0) }));
  both((s) => ({ id: 'phren', name: 'Nervo frénico', kind: 'nervo', critical: true, sigma0: 5, tube: T([[s * 38, 42, -2], [s * 36, 40, -40], [s * 34, 38, -80], [s * 30, 36, -105]], 1.0) }));
  both((s) => ({ id: 'symp', name: 'Tronco simpático cervical', kind: 'nervo', critical: false, sigma0: 5, tube: T([[s * 24, 44, 40], [s * 22, 40, 10], [s * 21, 40, -30], [s * 20, 44, -70], [s * 20, 48, -100]], 1.2) }));
  both((s) => ({ id: 'lingN', name: 'Nervo lingual', kind: 'nervo', critical: true, sigma0: 6, tube: T([[s * 36, 20, 46], [s * 32, 4, 34], [s * 28, -10, 24], [s * 22, -24, 20], [s * 16, -34, 20]], 1.2) }));
  both((s) => ({ id: 'ansa', name: 'Ansa cervical', kind: 'nervo', critical: false, sigma0: 6, tube: T([[s * 29, 18, 14], [s * 28, 14, -10], [s * 27, 14, -40], [s * 24, 14, -55]], 0.7) }));
  both((s) => ({ id: 'bp', name: 'Plexo braquial (troncos)', kind: 'nervo', critical: true, sigma0: 6, tube: T([[s * 42, 48, -30], [s * 50, 46, -60], [s * 60, 44, -90], [s * 70, 42, -110]], 3) }));
  // ----- músculos
  both((s) => ({ id: 'scm', name: 'Músculo esternocleidomastoideu', kind: 'músculo', critical: false, sigma0: 5, tube: T([[s * 52, 48, 58], [s * 48, 36, 30], [s * 42, 24, 0], [s * 34, 14, -40], [s * 22, 6, -80], [s * 10, 4, -102]], 6, 8, 9, 8, 6, 5) }));
  both((s) => ({ id: 'scmClav', name: 'Cabeça clavicular do ECM', kind: 'músculo', critical: false, sigma0: 6, tube: T([[s * 42, 24, 0], [s * 40, 22, -50], [s * 36, 22, -102]], 4, 5, 5) }));
  both((s) => ({ id: 'digP', name: 'Ventre posterior do digástrico', kind: 'músculo', critical: false, sigma0: 5, tube: T([[s * 44, 46, 52], [s * 36, 30, 28], [s * 26, 14, 12], [s * 16, 0, 4]], 4, 5, 4, 2) }));
  both((s) => ({ id: 'digA', name: 'Ventre anterior do digástrico', kind: 'músculo', critical: false, sigma0: 5, tube: T([[s * 16, 0, 4], [s * 12, -18, 16], [s * 7, -34, 30]], 2, 4, 3) }));
  both((s) => ({ id: 'omo', name: 'Músculo omo-hioideu', kind: 'músculo', critical: false, sigma0: 6, tube: T([[s * 9, -4, -2], [s * 20, 4, -28], [s * 32, 14, -48], [s * 46, 32, -70], [s * 62, 50, -95]], 3) }));
  both((s) => ({ id: 'sh', name: 'Músculo esterno-hioideu', kind: 'músculo', critical: false, sigma0: 5, tube: T([[s * 6, -8, -3], [s * 7, -8, -30], [s * 9, -2, -60], [s * 12, 10, -100]], 4) }));
  both((s) => ({ id: 'st', name: 'Músculo esternotiroideu', kind: 'músculo', critical: false, sigma0: 5, tube: T([[s * 14, 0, -24], [s * 14, 0, -50], [s * 14, 6, -75], [s * 14, 14, -100]], 4) }));
  both((s) => ({ id: 'scaA', name: 'Músculo escaleno anterior', kind: 'músculo', critical: false, sigma0: 6, tube: T([[s * 28, 44, 0], [s * 32, 40, -40], [s * 36, 36, -80], [s * 40, 32, -108]], 5) }));
  both((s) => ({ id: 'scaM', name: 'Músculo escaleno médio', kind: 'músculo', critical: false, sigma0: 6, tube: T([[s * 32, 52, 10], [s * 38, 50, -40], [s * 46, 48, -90], [s * 50, 46, -110]], 6) }));
  one({ id: 'mylo', name: 'Músculo milo-hioideu', kind: 'músculo', critical: false, sigma0: 6, ellipsoid: { c: [0, -20, 16], r: [26, 18, 2.5] } });
  // ----- glândulas e paratiroides
  both((s) => ({ id: 'thy', name: 'Lobo da tiroide', kind: 'glândula', critical: false, sigma0: 5, ellipsoid: { c: [s * 18, 16, -60], r: [8, 9, 20] } }));
  one({ id: 'isth', name: 'Istmo da tiroide', kind: 'glândula', critical: false, sigma0: 5, ellipsoid: { c: [0, 4, -58], r: [10, 3, 6] } });
  both((s) => ({ id: 'smg', name: 'Glândula submandibular', kind: 'glândula', critical: false, sigma0: 5, ellipsoid: { c: [s * 30, -8, 18], r: [10, 14, 9] } }));
  both((s) => ({ id: 'par', name: 'Glândula parótida (lobo inferior)', kind: 'glândula', critical: false, sigma0: 6, ellipsoid: { c: [s * 48, 26, 44], r: [10, 16, 22] } }));
  both((s) => ({ id: 'ptS', name: 'Paratiroide superior', kind: 'paratiroide', critical: true, sigma0: 6, ellipsoid: { c: [s * 17, 26, -44], r: [3, 2, 2] }, note: 'Posição relativamente constante: posterior ao lobo, ≈ 1 cm acima do cruzamento recorrente/artéria tiroideia inferior.' }));
  both((s) => ({ id: 'ptI', name: 'Paratiroide inferior', kind: 'paratiroide', critical: true, sigma0: 10, ellipsoid: { c: [s * 17, 22, -80], r: [3, 2, 2] }, note: 'Muito variável (polo inferior, ligamento tirotímico, timo).' }));
  // ----- cartilagens e vísceras
  one({ id: 'hyoid', name: 'Osso hioide', kind: 'cartilagem', critical: false, sigma0: 3, tube: T([[-22, 14, 4], [-14, 3, 1], [0, 0, 0], [14, 3, 1], [22, 14, 4]], 2.5) });
  one({ id: 'thyC', name: 'Cartilagem tiroide', kind: 'cartilagem', critical: false, sigma0: 3, tube: T([[-18, 14, -32], [-12, 2, -24], [0, -6, -18], [12, 2, -24], [18, 14, -32]], 2) });
  one({ id: 'cric', name: 'Cartilagem cricoide', kind: 'cartilagem', critical: false, sigma0: 3, tube: T(Array.from({ length: 17 }, (_, i) => [10 * Math.sin((i / 16) * 2 * Math.PI), 14 - 10 * Math.cos((i / 16) * 2 * Math.PI), -42] as Vec3), 2.2) });
  one({ id: 'eso', name: 'Esófago cervical', kind: 'víscera', critical: false, sigma0: 4, tube: T([[2, 30, -30], [4, 32, -60], [5, 34, -105]], 7) });
  return out;
}

export const ATLAS: AtlasDef[] = atlasDefs();

// ---------------------------------------------------------------- entrada / saída
export interface ModelInput {
  vol: Pick<Volume, 'dims' | 'spacing' | 'origin'>;
  labels: Uint8Array;
  structs: Uint8Array | null;
  names: Map<number, string>;
  midX: number;
  /** marcos corrigidos à mão (LPS) */
  manual?: Partial<Record<LandmarkKey, Vec3>>;
  /** o tumor desloca as estruturas para a sua superfície (true) ou só as assinala (false) */
  tumorDisplaces?: boolean;
}

export interface LandmarkResult {
  key: LandmarkKey;
  name: string;
  canon: Vec3;
  pos: Vec3 | null;
  source: 'auto' | 'manual' | 'ausente';
  how?: string;
  /** erro de previsão sem este marco (validação cruzada), mm */
  looMm?: number;
}

export interface ModelStructure {
  id: string;
  name: string;
  kind: Kind;
  side: Side;
  critical: boolean;
  color: string;
  source: Source;
  /** nome da estrutura do doente que a substitui (source = imagem) */
  imageName?: string;
  /** centro da linha (tubo) e raio por ponto; ou malha (glândulas) */
  pts?: Vec3[];
  r?: number[];
  sigma: number[];
  mesh?: MeshData;
  sigmaMm: number;
  tumorMinMm: number | null;
  inTumor: boolean;
  displaced: boolean;
  conflicts: number;
  note?: string;
}

export interface NeckModel {
  landmarks: LandmarkResult[];
  structures: ModelStructure[];
  anchors: number;
  imageAnchors: string[];
  looMeanMm: number | null;
  looMaxMm: number | null;
  warp: Warp;
  warnings: string[];
}

// ---------------------------------------------------------------- acesso ao volume
class Grid {
  nx: number;
  ny: number;
  nz: number;
  constructor(public g: ModelInput['vol']) {
    [this.nx, this.ny, this.nz] = g.dims;
  }
  idx(p: Vec3): number {
    const i = Math.round((p[0] - this.g.origin[0]) / this.g.spacing[0]);
    const j = Math.round((p[1] - this.g.origin[1]) / this.g.spacing[1]);
    const k = Math.round((p[2] - this.g.origin[2]) / this.g.spacing[2]);
    if (i < 0 || j < 0 || k < 0 || i >= this.nx || j >= this.ny || k >= this.nz) return -1;
    return i + this.nx * (j + this.ny * k);
  }
  k(z: number) {
    return Math.round((z - this.g.origin[2]) / this.g.spacing[2]);
  }
  pos(id: number): Vec3 {
    return posOf(this.g, id);
  }
}

const DIRS: Vec3[] = (() => {
  const d: Vec3[] = [];
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) if (a || b || c) d.push(norm([a, b, c]));
  return d;
})();

// ---------------------------------------------------------------- estruturas do doente
const SIDE_OF = (name: string): Side => (/\bdta\.?|\bdireit/i.test(name) ? -1 : /\besq\.?|\besquerd/i.test(name) ? 1 : 0);

interface ImageStruct {
  name: string;
  vox: number[];
}

/** Agrupa os voxels das estruturas do doente por papel anatómico e lado. */
function imageStructures(inp: ModelInput, G: Grid) {
  const want: { role: string; re: RegExp; not?: RegExp }[] = [
    { role: 'mand', re: /\bmand[ií]bula\b/i, not: /nervo|alveolar|canal/i },
    { role: 'hyoid', re: /hi[oó]ide/i },
    { role: 'thyC', re: /cartilagem tiroide|tiroide.*cartilagem/i },
    { role: 'cric', re: /cric[oó]ide/i },
    { role: 'cca', re: /car[oó]tida/i, not: /externa|interna|ext\b|int\b/i },
    { role: 'ica', re: /car[oó]tida interna/i },
    { role: 'eca', re: /car[oó]tida externa/i },
    { role: 'ijv', re: /jugular interna|jugular(?! externa| anterior)/i, not: /externa|anterior/i },
    { role: 'scm', re: /esternocleidomastoideu/i },
    { role: 'thy', re: /gl[aâ]ndula tiroide|^tiroide|lobo.*tiroide/i, not: /cartilagem/i },
    { role: 'smg', re: /submandibular/i, not: /n[ií]vel|gânglio/i },
    { role: 'par', re: /par[oó]tida/i, not: /n[ií]vel|gânglio/i },
    { role: 'eso', re: /es[oó]fago/i },
    { role: 'vert', re: /vertebral/i, not: /corpo|v[ée]rtebra /i },
  ];
  const roleOf = new Map<number, { role: string; side: Side; name: string }>();
  for (const [id, name] of inp.names) {
    const w = want.find((x) => x.re.test(name) && !(x.not && x.not.test(name)));
    if (w) roleOf.set(id, { role: w.role, side: SIDE_OF(name), name });
  }
  const out = new Map<string, ImageStruct>(); // chave role:side (side 0 = sem lado)
  if (!inp.structs || !roleOf.size) return out;
  const s = inp.structs;
  for (let i = 0; i < s.length; i++) {
    const v = s[i];
    if (!v) continue;
    const r = roleOf.get(v);
    if (!r) continue;
    let side = r.side;
    // estruturas sem lado (tiroide, glândulas, carótidas sem lado) separam-se pela linha média
    if (side === 0 && ['cca', 'ica', 'eca', 'ijv', 'scm', 'thy', 'smg', 'par', 'vert'].includes(r.role)) {
      const x = G.g.origin[0] + (i % G.nx) * G.g.spacing[0];
      side = x < inp.midX ? -1 : 1;
    }
    const key = `${r.role}:${side}`;
    let e = out.get(key);
    if (!e) out.set(key, (e = { name: r.name, vox: [] }));
    e.vox.push(i);
  }
  return out;
}

/** Centroides por fatia (z, de baixo para cima) de uma estrutura alongada. */
function zCurve(G: Grid, vox: number[], binMm = 5, minCount = 4): Vec3[] {
  const bins = new Map<number, { s: Vec3; n: number }>();
  for (const id of vox) {
    const p = G.pos(id);
    const b = Math.floor(p[2] / binMm);
    let e = bins.get(b);
    if (!e) bins.set(b, (e = { s: [0, 0, 0], n: 0 }));
    e.s = add(e.s, p);
    e.n++;
  }
  return [...bins].filter(([, e]) => e.n >= minCount).sort((a, b) => a[0] - b[0]).map(([, e]) => mul(e.s, 1 / e.n));
}

const centroidOf = (G: Grid, vox: number[]): Vec3 => mul(vox.reduce((a, id) => add(a, G.pos(id)), [0, 0, 0] as Vec3), 1 / Math.max(1, vox.length));

/** Ponto da curva (ordenada em z) à cota z, por interpolação; null fora do intervalo. */
function curveAtZ(c: Vec3[], z: number): Vec3 | null {
  if (c.length < 2) return null;
  for (let i = 0; i + 1 < c.length; i++) {
    const a = c[i], b = c[i + 1];
    const lo = Math.min(a[2], b[2]), hi = Math.max(a[2], b[2]);
    if (z >= lo - 1e-6 && z <= hi + 1e-6) {
      const t = hi > lo ? (z - a[2]) / (b[2] - a[2]) : 0;
      return lerp(a, b, t);
    }
  }
  return null;
}
const zRange = (c: Vec3[]) => [Math.min(...c.map((p) => p[2])), Math.max(...c.map((p) => p[2]))] as const;

/** Reamostra uma polilinha a cada `step` mm. */
function resample(pts: Vec3[], step = 2): Vec3[] {
  if (pts.length < 2) return pts.slice();
  const out: Vec3[] = [pts[0]];
  let carry = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], L = dist(a, b);
    let t = step - carry;
    while (t <= L) {
      out.push(lerp(a, b, t / L));
      t += step;
    }
    carry = L - (t - step);
  }
  if (dist(out[out.length - 1], pts[pts.length - 1]) > 0.3) out.push(pts[pts.length - 1]);
  return out;
}

/** Desloca uma polilinha para que os pontos de índice `idx` (na polilinha original) caiam nos alvos; interpola entre fixações. */
function pin(pts: Vec3[], pins: { i: number; to?: Vec3 }[]): Vec3[] {
  const P = pins.map((p) => ({ i: Math.max(0, Math.min(pts.length - 1, p.i)), d: p.to ? sub(p.to, pts[Math.max(0, Math.min(pts.length - 1, p.i))]) : ([0, 0, 0] as Vec3) })).sort((a, b) => a.i - b.i);
  if (!P.length) return pts;
  return pts.map((p, k) => {
    if (k <= P[0].i) return add(p, P[0].d);
    if (k >= P[P.length - 1].i) return add(p, P[P.length - 1].d);
    for (let m = 0; m + 1 < P.length; m++)
      if (k >= P[m].i && k <= P[m + 1].i) {
        const t = (k - P[m].i) / Math.max(1, P[m + 1].i - P[m].i);
        return add(p, lerp(P[m].d, P[m + 1].d, t));
      }
    return p;
  });
}

// ---------------------------------------------------------------- deteção de marcos
function detectLandmarks(inp: ModelInput, G: Grid, img: Map<string, ImageStruct>, trachea: Lumen2D[]): Map<LandmarkKey, { p: Vec3; how: string }> {
  const L = new Map<LandmarkKey, { p: Vec3; how: string }>();
  const mid = inp.midX;
  const applyManual = () => {
    for (const [k, p] of Object.entries(inp.manual ?? {})) if (p) L.set(k as LandmarkKey, { p, how: 'corrigido à mão' });
  };
  const mandVox = [...img].filter(([k]) => k.startsWith('mand:')).flatMap(([, v]) => v.vox);
  if (mandVox.length > 50) {
    const pts = mandVox.map((id) => G.pos(id));
    const sym = pts.filter((p) => Math.abs(p[0] - mid) < 8);
    if (sym.length) {
      const zMin = Math.min(...sym.map((p) => p[2]));
      const low = sym.filter((p) => p[2] < zMin + 2);
      L.set('Me', { p: mul(low.reduce((a, p) => add(a, p), [0, 0, 0] as Vec3), 1 / low.length), how: 'mandíbula segmentada' });
    }
    for (const [key, s] of [['GoR', -1], ['GoL', 1]] as const) {
      const lat = pts.filter((p) => (p[0] - mid) * s > 25);
      if (lat.length < 20) continue;
      let best = -Infinity;
      for (const p of lat) best = Math.max(best, p[1] - p[2]);
      const top = lat.filter((p) => p[1] - p[2] > best - 3);
      L.set(key, { p: mul(top.reduce((a, p) => add(a, p), [0, 0, 0] as Vec3), 1 / top.length), how: 'mandíbula segmentada' });
    }
  }
  const hy = img.get('hyoid:0');
  if (hy && hy.vox.length > 10) {
    const pts = hy.vox.map((id) => G.pos(id));
    const body = pts.filter((p) => Math.abs(p[0] - mid) < 8);
    const use = body.length > 5 ? body : pts;
    L.set('Hy', { p: mul(use.reduce((a, p) => add(a, p), [0, 0, 0] as Vec3), 1 / use.length), how: 'hioide segmentado' });
  }
  const tc = img.get('thyC:0');
  if (tc && tc.vox.length > 10) {
    const pts = tc.vox.map((id) => G.pos(id)).filter((p) => Math.abs(p[0] - mid) < 6);
    if (pts.length) {
      const yMin = Math.min(...pts.map((p) => p[1]));
      const ant = pts.filter((p) => p[1] < yMin + 6);
      const zMax = Math.max(...ant.map((p) => p[2]));
      const top = ant.filter((p) => p[2] > zMax - 2);
      L.set('TN', { p: mul(top.reduce((a, p) => add(a, p), [0, 0, 0] as Vec3), 1 / top.length), how: 'cartilagem tiroide segmentada' });
    }
  }
  const cr = img.get('cric:0');
  if (cr && cr.vox.length > 10) {
    const pts = cr.vox.map((id) => G.pos(id)).filter((p) => Math.abs(p[0] - mid) < 6);
    if (pts.length) {
      const yMin = Math.min(...pts.map((p) => p[1]));
      const ant = pts.filter((p) => p[1] < yMin + 3);
      L.set('Cr', { p: mul(ant.reduce((a, p) => add(a, p), [0, 0, 0] as Vec3), 1 / ant.length), how: 'cricoide segmentada' });
    }
  }
  // os marcos à mão definem os níveis onde se procuram a coluna, a pele e a traqueia
  applyManual();
  const lab = inp.labels;
  const [nx, ny] = G.g.dims, sp = G.g.spacing, o = G.g.origin;
  const iMid = Math.round((mid - o[0]) / sp[0]);
  /** extensão do corpo (pele) num corte, na linha média e lateralmente */
  const bodyExtent = (z: number) => {
    const k = G.k(z);
    if (k < 0 || k >= G.nz || iMid < 0 || iMid >= nx) return null;
    let yA = -1, yP = -1;
    for (let j = 0; j < ny; j++) if (lab[iMid + nx * (j + ny * k)] !== LABEL_NONE) {
      if (yA < 0) yA = j;
      yP = j;
    }
    if (yA < 0) return null;
    const jm = Math.round((yA + yP) / 2);
    let xR = -1, xL = -1;
    for (let i = 0; i < nx; i++) if (lab[i + nx * (jm + ny * k)] !== LABEL_NONE) {
      if (xR < 0) xR = i;
      xL = i;
    }
    return { yAnt: o[1] + yA * sp[1], yPost: o[1] + yP * sp[1], yMid: o[1] + jm * sp[1], xR: o[0] + xR * sp[0], xL: o[0] + xL * sp[0] };
  };
  /** face anterior dos corpos vertebrais à cota z (procura ±4 mm) */
  const vertebra = (z: number): Vec3 | null => {
    const e = bodyExtent(z);
    if (!e) return null;
    const yThr = e.yAnt + 0.35 * (e.yPost - e.yAnt);
    let best = Infinity;
    for (let dz = -4; dz <= 4; dz += sp[2]) {
      const k = G.k(z + dz);
      if (k < 0 || k >= G.nz) continue;
      for (let di = -Math.round(4 / sp[0]); di <= Math.round(4 / sp[0]); di++)
        for (let j = Math.max(0, Math.ceil((yThr - o[1]) / sp[1])); j < ny; j++)
          if (lab[iMid + di + nx * (j + ny * k)] === LABEL_BONE) {
            best = Math.min(best, o[1] + j * sp[1]);
            break;
          }
    }
    return Number.isFinite(best) ? [mid, best, z] : null;
  };
  const goZ = ['GoR', 'GoL'].map((k) => L.get(k as LandmarkKey)?.p[2]).filter((z): z is number => z !== undefined);
  const levels: [LandmarkKey, number | undefined][] = [
    ['PVgo', goZ.length ? goZ.reduce((a, b) => a + b, 0) / goZ.length : undefined],
    ['PVhy', L.get('Hy')?.p[2]],
    ['PVcr', L.get('Cr')?.p[2]],
    ['PVlow', L.has('Cr') ? L.get('Cr')!.p[2] - 50 : undefined],
  ];
  for (const [key, z] of levels) {
    if (z === undefined) continue;
    const v = vertebra(z);
    if (v) L.set(key, { p: v, how: 'osso da coluna na TAC' });
  }
  for (const [lvl, zl] of [['Hy', L.get('Hy')?.p[2]], ['Cr', L.get('Cr')?.p[2]]] as const) {
    if (zl === undefined) continue;
    const e = bodyExtent(zl);
    if (!e) continue;
    L.set(`SkAnt${lvl}` as LandmarkKey, { p: [mid, e.yAnt, zl], how: 'pele na TAC' });
    L.set(`SkLat${lvl}R` as LandmarkKey, { p: [e.xR, e.yMid, zl], how: 'pele na TAC' });
    L.set(`SkLat${lvl}L` as LandmarkKey, { p: [e.xL, e.yMid, zl], how: 'pele na TAC' });
  }
  if (trachea.length && L.has('Cr')) {
    const zc = L.get('Cr')!.p[2];
    const at = (z: number) => {
      let b: Lumen2D | null = null;
      for (const l of trachea) if (!b || Math.abs(l.z - z) < Math.abs(b.z - z)) b = l;
      return b && Math.abs(b.z - z) < 4 ? b : null;
    };
    const a = at(zc - 4), b = at(zc - 50);
    if (a) L.set('TrCr', { p: [a.cx, a.cy, a.z], how: 'lúmen traqueal na TAC' });
    if (b) L.set('TrLow', { p: [b.cx, b.cy, b.z], how: 'lúmen traqueal na TAC' });
  }
  // incisura jugular: manúbrio (osso anterior à traqueia, perto da linha média) mais alto abaixo da cricoide
  if (L.has('Cr') && trachea.length) {
    const zc = L.get('Cr')!.p[2];
    for (const l of [...trachea].sort((a, b) => b.z - a.z)) {
      if (l.z > zc - 30) continue;
      const k = l.k;
      let found: Vec3 | null = null;
      for (let di = -Math.round(12 / sp[0]); di <= Math.round(12 / sp[0]) && !found; di++)
        for (let j = 0; j < Math.round((l.yMin - o[1]) / sp[1]); j++)
          if (lab[iMid + di + nx * (j + ny * k)] === LABEL_BONE) {
            found = [mid, o[1] + j * sp[1], l.z];
            break;
          }
      if (found) {
        L.set('SN', { p: found, how: 'manúbrio na TAC' });
        break;
      }
    }
  }
  return L;
}

// ---------------------------------------------------------------- malhas
export function tubeMesh(pts: Vec3[], radii: number[], sides = 10): MeshData {
  const n = pts.length;
  const pos: number[] = [], nor: number[] = [], idx: number[] = [];
  if (n < 2) return { positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array() };
  let prevU: Vec3 | null = null;
  for (let i = 0; i < n; i++) {
    const t = norm(sub(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)]));
    let u: Vec3;
    if (!prevU) u = norm(cross(t, Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
    else {
      u = sub(prevU, mul(t, prevU[0] * t[0] + prevU[1] * t[1] + prevU[2] * t[2]));
      u = len(u) < 1e-6 ? norm(cross(t, [1, 0, 0])) : norm(u);
    }
    prevU = u;
    const v = cross(t, u);
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * 2 * Math.PI;
      const d = add(mul(u, Math.cos(a)), mul(v, Math.sin(a)));
      const p = add(pts[i], mul(d, radii[i]));
      pos.push(...p);
      nor.push(...d);
    }
  }
  for (let i = 0; i + 1 < n; i++)
    for (let k = 0; k < sides; k++) {
      const a = i * sides + k, b = i * sides + ((k + 1) % sides), c = a + sides, d = b + sides;
      idx.push(a, c, b, b, c, d);
    }
  // tampas
  for (const [i, sgn] of [[0, -1], [n - 1, 1]] as const) {
    const t = norm(sub(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)]));
    const ci = pos.length / 3;
    pos.push(...pts[i]);
    nor.push(...mul(t, sgn));
    for (let k = 0; k < sides; k++) {
      const a = i * sides + k, b = i * sides + ((k + 1) % sides);
      if (sgn < 0) idx.push(ci, b, a);
      else idx.push(ci, a, b);
    }
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(nor), indices: new Uint32Array(idx) };
}

/** Elipsoide (canónico) com os vértices transformados por `f`; normais recalculadas. */
export function ellipsoidMesh(c: Vec3, r: Vec3, f: (p: Vec3) => Vec3 = (p) => p, nLat = 10, nLon = 16): MeshData {
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= nLat; i++) {
    const th = (i / nLat) * Math.PI;
    for (let j = 0; j < nLon; j++) {
      const ph = (j / nLon) * 2 * Math.PI;
      pos.push(...f([c[0] + r[0] * Math.sin(th) * Math.cos(ph), c[1] + r[1] * Math.sin(th) * Math.sin(ph), c[2] + r[2] * Math.cos(th)]));
    }
  }
  for (let i = 0; i < nLat; i++)
    for (let j = 0; j < nLon; j++) {
      const a = i * nLon + j, b = i * nLon + ((j + 1) % nLon), cc = a + nLon, d = b + nLon;
      idx.push(a, b, cc, b, d, cc);
    }
  const positions = new Float32Array(pos), indices = new Uint32Array(idx);
  return { positions, normals: vertexNormals(positions, indices), indices };
}

function vertexNormals(p: Float32Array, idx: Uint32Array): Float32Array {
  const n = new Float32Array(p.length);
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
    const e1: Vec3 = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const e2: Vec3 = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const f = cross(e1, e2);
    for (const v of [a, b, c]) {
      n[v] += f[0];
      n[v + 1] += f[1];
      n[v + 2] += f[2];
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    // os elipsoides são gerados com as faces para dentro: inverte para fora
    n[i] /= -l;
    n[i + 1] /= -l;
    n[i + 2] /= -l;
  }
  return n;
}

// ---------------------------------------------------------------- construção do modelo
export function buildNeckModel(inp: ModelInput): NeckModel {
  const G = new Grid(inp.vol);
  const warnings: string[] = [];
  const img = imageStructures(inp, G);
  const trachea = trackTrachea({ vol: inp.vol as Volume, labels: inp.labels, midX: inp.midX }, Infinity);
  const auto = detectLandmarks(inp, G, img, trachea);

  // 1) marcos: manuais têm prioridade
  const lms: LandmarkResult[] = LANDMARKS.map((l) => {
    const m = inp.manual?.[l.key];
    if (m) return { key: l.key, name: l.name, canon: l.canon, pos: m, source: 'manual', how: 'corrigido à mão' };
    const a = auto.get(l.key);
    return a ? { key: l.key, name: l.name, canon: l.canon, pos: a.p, source: 'auto', how: a.how } : { key: l.key, name: l.name, canon: l.canon, pos: null, source: 'ausente' };
  });
  const used = lms.filter((l) => l.pos);
  if (used.length < 4) throw new Error(`Só ${used.length} marco(s) encontrado(s): marque pelo menos o mento, os gónios e o hioide (cursor 2D → «usar cursor») ou corra a IA de segmentação.`);
  const src1 = used.map((l) => l.canon), dst1 = used.map((l) => l.pos!);
  const warp1 = fitWarp(src1, dst1, 0);
  if (warp1.kind !== 'tps') warnings.push('Poucos marcos: o atlas foi só transladado (sem ajuste de forma).');

  // 2) âncoras da imagem: pares atlas canónico → estrutura do doente
  const defsById = new Map(ATLAS.map((d) => [d.id, d]));
  const sideKey = (s: Side) => (s < 0 ? 'R' : 'L');
  const imageCurves = new Map<string, Vec3[]>(); // id do atlas → curva do doente
  const imageBlobs = new Map<string, { c: Vec3; vox: number[]; name: string }>();
  const confirmed = new Map<string, string>(); // id do atlas → nome da estrutura do doente
  const pairsS: Vec3[] = [], pairsD: Vec3[] = [];
  const imageAnchors: string[] = [];
  const tubeRoles = ['cca', 'ica', 'eca', 'ijv', 'scm', 'eso', 'vert'];
  for (const [key, st] of img) {
    const [role, sStr] = key.split(':');
    const s = Number(sStr) as Side;
    const id = role === 'eso' ? 'eso' : role === 'hyoid' || role === 'thyC' || role === 'cric' ? role : s ? `${role}:${sideKey(s)}` : null;
    if (!id || !defsById.has(id)) continue;
    const def = defsById.get(id)!;
    if (tubeRoles.includes(role) && def.tube) {
      const curve = zCurve(G, st.vox);
      if (curve.length < 2) continue;
      imageCurves.set(id, curve);
      confirmed.set(id, st.name);
      // correspondência por z depois do 1.º ajuste; amostra até 5 pares por estrutura
      const canon = resample(def.tube.pts, 3);
      const warped = canon.map((p) => warp1.apply(p));
      const cand: [Vec3, Vec3][] = [];
      for (const q of curve) {
        let bi = -1, bd = Infinity;
        warped.forEach((w, i) => {
          const d = Math.abs(w[2] - q[2]);
          if (d < bd) {
            bd = d;
            bi = i;
          }
        });
        if (bi >= 0 && bd < 3) cand.push([canon[bi], q]);
      }
      const stepI = Math.max(1, Math.floor(cand.length / 5));
      for (let i = 0; i < cand.length; i += stepI) {
        pairsS.push(cand[i][0]);
        pairsD.push(cand[i][1]);
      }
      imageAnchors.push(st.name);
    } else if (def.ellipsoid || role === 'hyoid' || role === 'thyC' || role === 'cric') {
      const c = centroidOf(G, st.vox);
      imageBlobs.set(id, { c, vox: st.vox, name: st.name });
      confirmed.set(id, st.name);
      if (def.ellipsoid) {
        pairsS.push(def.ellipsoid.c);
        pairsD.push(c);
        imageAnchors.push(st.name);
      }
    }
  }
  // a carótida sem distinção comum/interna que sobe acima da bifurcação faz também de interna
  for (const s of [-1, 1] as const) {
    const id = `cca:${sideKey(s)}`, c = imageCurves.get(id);
    if (!c || imageCurves.has(`ica:${sideKey(s)}`)) continue;
    const bif = warp1.apply(defsById.get(id)!.tube!.pts.at(-1)!)[2];
    const above = c.filter((p) => p[2] > bif + 2);
    if (above.length >= 2) {
      imageCurves.set(`ica:${sideKey(s)}`, above);
      confirmed.set(`ica:${sideKey(s)}`, confirmed.get(id)!);
    }
  }
  const warp = pairsS.length ? fitWarp([...src1, ...pairsS], [...dst1, ...pairsD], 1) : warp1;
  const anchorPts: Vec3[] = [...dst1, ...pairsD, ...[...imageCurves.values()].flat()];
  const anchorIdx = new PointIndex(anchorPts, 8);

  // validação cruzada (deixar um de fora) nos marcos
  let looMean: number | null = null, looMax: number | null = null;
  if (used.length >= 7) {
    const errs: number[] = [];
    used.forEach((l, i) => {
      const w = fitWarp(src1.filter((_, j) => j !== i), dst1.filter((_, j) => j !== i), 0);
      const e = dist(w.apply(l.canon), l.pos!);
      l.looMm = e;
      errs.push(e);
    });
    looMean = errs.reduce((a, b) => a + b, 0) / errs.length;
    looMax = Math.max(...errs);
  }

  // 3) geometria efetiva (imagem > atlas deformado)
  const warpedTube = (id: string) => {
    const d = defsById.get(id)!;
    return resample(d.tube!.pts, 3).map((p) => warp.apply(p));
  };
  const eff = (id: string): Vec3[] => imageCurves.get(id) ?? [...warpedTube(id)].sort((a, b) => a[2] - b[2]);
  const blobC = (id: string): Vec3 => imageBlobs.get(id)?.c ?? warp.apply(defsById.get(id)!.ellipsoid!.c);
  const at = (id: string, z: number): Vec3 | null => {
    const c = eff(id);
    const p = curveAtZ(c, z);
    if (p) return p;
    const [lo, hi] = zRange(c);
    return z < lo ? c[0] : z > hi ? c[c.length - 1] : null;
  };
  const lm = (k: LandmarkKey) => lms.find((l) => l.key === k)!.pos ?? warp.apply(LANDMARKS.find((l) => l.key === k)!.canon);
  const pvLine = (z: number): number => {
    const pv = (['PVgo', 'PVhy', 'PVcr', 'PVlow'] as LandmarkKey[]).map(lm).sort((a, b) => a[2] - b[2]);
    return curveAtZ(pv, z)?.[1] ?? (z < pv[0][2] ? pv[0][1] : pv[pv.length - 1][1]);
  };

  // 4) estruturas
  const structures: ModelStructure[] = [];
  const relSigma = new Map<string, number>();
  for (const def of ATLAS) {
    const s = def.side;
    const S = sideKey(s);
    const base: ModelStructure = {
      id: def.id, name: def.name, kind: def.kind, side: s, critical: def.critical, color: def.color, source: 'atlas',
      sigma: [], sigmaMm: def.sigma0, tumorMinMm: null, inTumor: false, displaced: false, conflicts: 0, note: def.note,
    };
    if (confirmed.has(def.id)) {
      base.source = 'imagem';
      base.imageName = confirmed.get(def.id);
      base.sigmaMm = Math.max(...inp.vol.spacing);
      const c = imageCurves.get(def.id);
      const b = imageBlobs.get(def.id);
      if (c) {
        base.pts = c;
        base.r = c.map(() => def.tube?.r[0] ?? 2);
      } else if (b) {
        // elipsoide com o volume e as dimensões da estrutura do doente (sólido uniforme: r = √5 · desvio-padrão)
        const sd: Vec3 = [0, 0, 0];
        for (const id of b.vox) {
          const q = sub(G.pos(id), b.c);
          sd[0] += q[0] ** 2;
          sd[1] += q[1] ** 2;
          sd[2] += q[2] ** 2;
        }
        const r = sd.map((x) => Math.max(1, Math.sqrt((5 * x) / b.vox.length))) as Vec3;
        base.pts = [b.c];
        base.r = [Math.max(...r)];
        base.mesh = ellipsoidMesh(b.c, r);
      }
      base.sigma = (base.pts ?? [0]).map(() => base.sigmaMm);
      structures.push(base);
      continue;
    }
    if (def.ellipsoid) {
      let c = def.ellipsoid.c;
      let f = (p: Vec3) => warp.apply(p);
      // paratiroides: relação com o lobo da tiroide do doente
      if (def.kind === 'paratiroide' && imageBlobs.has(`thy:${S}`)) {
        const lobe = imageBlobs.get(`thy:${S}`)!.vox.map((id) => G.pos(id));
        const zc = lm('Cr')[2];
        let target: Vec3 | null = null;
        if (def.id.startsWith('ptS')) {
          const sl = lobe.filter((p) => Math.abs(p[2] - zc) < 4);
          if (sl.length) {
            const yMax = Math.max(...sl.map((p) => p[1]));
            const post = sl.filter((p) => p[1] > yMax - 2);
            target = add(mul(post.reduce((a, p) => add(a, p), [0, 0, 0] as Vec3), 1 / post.length), [0, 2.5, 0]);
          }
        } else {
          const zMin = Math.min(...lobe.map((p) => p[2]));
          const low = lobe.filter((p) => p[2] < zMin + 8);
          const yMax = Math.max(...low.map((p) => p[1]));
          const post = low.filter((p) => p[1] > yMax - 3);
          target = add(mul(post.reduce((a, p) => add(a, p), [0, 0, 0] as Vec3), 1 / post.length), [s * 1.5, 2.5, -2]);
        }
        if (target) {
          const t = target;
          c = [0, 0, 0];
          f = (p) => add(p, t);
          base.source = 'relação';
          relSigma.set(def.id, def.id.startsWith('ptS') ? 4 : 8);
        }
      }
      base.mesh = ellipsoidMesh(c, def.ellipsoid.r, f);
      base.pts = [f(c)];
      base.r = [Math.max(...def.ellipsoid.r)];
      structures.push(base);
      continue;
    }
    // ---- tubos
    let pts = warpedTube(def.id);
    const canonN = def.tube!.pts.length;
    const k = (i: number) => Math.round((i * (pts.length - 1)) / Math.max(1, canonN - 1)); // índice original → reamostrado
    const z = (p: Vec3) => p[2];
    const vertical = (fn: (zz: number) => Vec3 | null, zTop: number, zBot: number) => {
      const rel: Vec3[] = [];
      for (let zz = zTop; zz >= zBot; zz -= 3) {
        const p = fn(zz);
        if (p) rel.push(p);
      }
      if (rel.length < 3) return false;
      // junta o atlas deslocado acima e abaixo do troço relacional
      const above = pts.filter((p) => z(p) > rel[0][2] + 1.5);
      const below = pts.filter((p) => z(p) < rel[rel.length - 1][2] - 1.5);
      const dA = above.length ? sub(rel[0], curveAtZ([...pts].sort((a, b) => a[2] - b[2]), rel[0][2]) ?? above[above.length - 1]) : ([0, 0, 0] as Vec3);
      const dB = below.length ? sub(rel[rel.length - 1], curveAtZ([...pts].sort((a, b) => a[2] - b[2]), rel[rel.length - 1][2]) ?? below[0]) : ([0, 0, 0] as Vec3);
      pts = [...above.map((p) => add(p, dA)), ...rel, ...below.map((p) => add(p, dB))];
      base.source = 'relação';
      return true;
    };
    const ccaId = `cca:${S}`, icaId = `ica:${S}`, ecaId = `eca:${S}`, ijvId = `ijv:${S}`;
    const bifZ = zRange(eff(ccaId))[1];
    const hasSheath = imageCurves.has(ccaId) || imageCurves.has(ijvId);
    switch (def.id.split(':')[0]) {
      case 'vagus': {
        if (!hasSheath) break;
        const [lo1, hi1] = zRange(eff(ijvId));
        const lo = Math.max(lo1, zRange(eff(ccaId))[0]), hi = Math.min(hi1, zRange(eff(icaId))[1]);
        if (vertical((zz) => {
          const a = zz <= bifZ ? at(ccaId, zz) : at(icaId, zz), b = at(ijvId, zz);
          return a && b ? add(lerp(a, b, 0.5), [0, 5, 0]) : null;
        }, hi, lo)) relSigma.set(def.id, 3);
        break;
      }
      case 'rln': {
        if (!trachea.length) break;
        const zc = lm('Cr')[2];
        const lum = trachea.filter((l) => l.z <= zc - 2 && l.z >= zc - 70).sort((a, b) => b.z - a.z);
        if (lum.length < 3) break;
        const byZ = (zz: number) => {
          let b: Lumen2D | null = null;
          for (const l of lum) if (!b || Math.abs(l.z - zz) < Math.abs(b.z - zz)) b = l;
          if (!b || Math.abs(b.z - zz) > 3) return null;
          const rx = (b.xMax - b.xMin) / 2 + 3, ry = (b.yMax - b.yMin) / 2;
          const drift = s < 0 ? Math.max(0, zc - 35 - zz) * 0.3 : Math.max(0, zc - 35 - zz) * 0.08;
          return [b.cx + s * (rx + drift), b.cy + 0.6 * ry + 2, zz] as Vec3;
        };
        if (vertical(byZ, lum[0].z, lum[lum.length - 1].z)) relSigma.set(def.id, 4);
        break;
      }
      case 'symp': {
        if (!hasSheath) break;
        const [lo, hi] = zRange(eff(ccaId));
        if (vertical((zz) => {
          const a = at(ccaId, zz);
          return a ? [a[0] - s * 3, Math.min(a[1] + 11, pvLine(zz) - 2), zz] : null;
        }, Math.min(hi, bifZ), lo)) relSigma.set(def.id, 5);
        break;
      }
      case 'phren': {
        if (!imageCurves.has(ijvId)) break;
        const [lo, hi] = zRange(eff(ijvId));
        if (vertical((zz) => {
          const a = at(ijvId, zz);
          return a ? add(a, [s * 6, 12, 0]) : null;
        }, Math.min(hi, lm('Hy')[2] + 5), lo)) relSigma.set(def.id, 5);
        break;
      }
      case 'xii': {
        if (!imageCurves.has(icaId) && !imageCurves.has(ccaId)) break;
        const cz = bifZ + 15, a = at(icaId, cz);
        if (a) {
          pts = pin(pts, [{ i: 0 }, { i: k(2), to: add(a, [s * 5, -3, 0]) }, { i: pts.length - 1 }]);
          base.source = 'relação';
          relSigma.set(def.id, 4);
        }
        break;
      }
      case 'ansa': {
        if (!hasSheath) break;
        const top = pts[0][2], bot = lm('Cr')[2] - 12;
        if (vertical((zz) => {
          const a = zz <= bifZ ? at(ccaId, zz) : at(icaId, zz);
          return a ? add(a, [0, -5.5, 0]) : null;
        }, top, bot)) relSigma.set(def.id, 5);
        break;
      }
      case 'sta': case 'lingA': case 'facA': case 'occA': {
        if (!hasSheath) break;
        const z0 = pts[0][2];
        const a = z0 <= bifZ ? at(ccaId, z0) : imageCurves.has(ecaId) ? at(ecaId, z0) : at(icaId, z0) && add(at(icaId, z0)!, [0, -6, 0]);
        if (a) {
          pts = pin(pts, [{ i: 0, to: a }, { i: pts.length - 1 }]);
          base.source = 'relação';
        }
        break;
      }
      case 'cfv': case 'mtv': {
        if (!imageCurves.has(ijvId)) break;
        const zl = pts[pts.length - 1][2], a = at(ijvId, zl);
        const pins: { i: number; to?: Vec3 }[] = [{ i: 0 }];
        if (def.id.startsWith('mtv')) pins[0] = { i: 0, to: add(blobC(`thy:${S}`), [s * 7, 2, 0]) };
        if (a) pins.push({ i: pts.length - 1, to: a });
        pts = pin(pts, pins);
        base.source = 'relação';
        break;
      }
      case 'ita': {
        if (!imageBlobs.has(`thy:${S}`)) break;
        pts = pin(pts, [{ i: 0 }, { i: pts.length - 1, to: add(blobC(`thy:${S}`), [s * 4, 7, -6]) }]);
        base.source = 'relação';
        break;
      }
      case 'omo': {
        if (!hasSheath) break;
        const zc = lm('Cr')[2], a = at(ccaId, zc), b = at(ijvId, zc);
        if (a && b) {
          pts = pin(pts, [{ i: 0 }, { i: k(2), to: add(lerp(a, b, 0.5), [0, -10, 0]) }, { i: pts.length - 1 }]);
          base.source = 'relação';
        }
        break;
      }
      case 'xi': case 'gan': {
        const scm = img.get(`scm:${s}`);
        if (!scm) break;
        const sp = scm.vox.map((id) => G.pos(id));
        const [lo, hi] = zRange(sp);
        const near = (zz: number) => sp.filter((p) => Math.abs(p[2] - zz) < 3);
        const zA = hi - 0.25 * (hi - lo), zB = hi - 0.42 * (hi - lo);
        const A = near(zA), B = near(zB);
        if (A.length < 3 || B.length < 3) break;
        const cA = mul(A.reduce((x, p) => add(x, p), [0, 0, 0] as Vec3), 1 / A.length);
        const yMax = Math.max(...B.map((p) => p[1]));
        const post = B.filter((p) => p[1] > yMax - 2);
        const bP = add(mul(post.reduce((x, p) => add(x, p), [0, 0, 0] as Vec3), 1 / post.length), [0, 2, 0]);
        if (def.id.startsWith('xi')) pts = pin(pts, [{ i: 0 }, { i: k(2), to: add(cA, [-s * 4, 0, 0]) }, { i: k(4), to: bP }]);
        else pts = pin(pts, [{ i: 0, to: add(bP, [0, 0, -6]) }]);
        base.source = 'relação';
        relSigma.set(def.id, 5);
        break;
      }
      case 'mmn': {
        const mv = [...img].filter(([kk]) => kk.startsWith('mand:')).flatMap(([, v]) => v.vox);
        if (mv.length < 50) break;
        const go = lm(s < 0 ? 'GoR' : 'GoL');
        const side = mv.map((id) => G.pos(id)).filter((p) => (p[0] - inp.midX) * s > 12);
        const bins = new Map<number, Vec3[]>();
        for (const p of side) {
          const b = Math.floor(p[1] / 4);
          if (!bins.has(b)) bins.set(b, []);
          bins.get(b)!.push(p);
        }
        const border: Vec3[] = [];
        for (const [, ps] of [...bins].sort((a, b) => b[0] - a[0])) {
          if (ps[0][1] > go[1] + 2) continue;
          const zMin = Math.min(...ps.map((p) => p[2]));
          const low = ps.filter((p) => p[2] < zMin + 1.5);
          const c = mul(low.reduce((x, p) => add(x, p), [0, 0, 0] as Vec3), 1 / low.length);
          if (Math.abs(c[0] - inp.midX) < 22) break;
          border.push(c);
        }
        if (border.length < 4) break;
        let acc = 0;
        const rel = border.map((p, i) => {
          if (i) acc += dist(p, border[i - 1]);
          return add(p, [s * 2, 0, acc < 25 ? -8 + acc * 0.2 : 2]);
        });
        pts = [add(rel[0], [0, 6, 8]), ...rel];
        base.source = 'relação';
        relSigma.set(def.id, 5);
        break;
      }
      default:
        break;
    }
    base.pts = pts;
    base.r = resample(def.tube!.pts, 3).map((_, i, arr) => {
      const t = (i / Math.max(1, arr.length - 1)) * (canonN - 1), a = Math.floor(t), b = Math.min(canonN - 1, a + 1);
      return def.tube!.r[a] + (def.tube!.r[b] - def.tube!.r[a]) * (t - a);
    });
    if (base.r.length !== pts.length) base.r = pts.map((_, i) => base.r![Math.min(base.r!.length - 1, Math.round((i * (base.r!.length - 1)) / Math.max(1, pts.length - 1)))]);
    structures.push(base);
  }

  // 5) a imagem manda: profundidade sob a pele, osso/ar, tumor
  const lab = inp.labels;
  const labelAt = (p: Vec3) => {
    const i = G.idx(p);
    return i < 0 ? LABEL_NONE : lab[i];
  };
  const toSkin = (p: Vec3): { q: Vec3; d: number; dir: Vec3 } | null => {
    let best: { q: Vec3; d: number; dir: Vec3 } | null = null;
    for (const dir of DIRS)
      for (let t = 1; t <= 60; t += 1) {
        if (best && t >= best.d) break;
        const q = add(p, mul(dir, t));
        if (labelAt(q) === LABEL_NONE) {
          best = { q, d: t, dir };
          break;
        }
      }
    return best;
  };
  const softNear = (p: Vec3): Vec3 | null => {
    for (let r = 1; r <= 8; r++)
      for (const dir of DIRS) {
        const q = add(p, mul(dir, r));
        const l = labelAt(q);
        if (l !== LABEL_BONE && l !== LABEL_AIR && l !== LABEL_NONE) return q;
      }
    return null;
  };
  // tumor
  const tumorIds = new Set<number>();
  for (const [id, n] of inp.names) if (/tumor|neoplasia|lesão|les[aã]o tumoral/i.test(n)) tumorIds.add(id);
  let tumorIdx: PointIndex | null = null;
  const tumorC: Vec3[] = [];
  if (inp.structs && tumorIds.size) {
    const tv: number[] = [];
    for (let i = 0; i < inp.structs.length; i++) if (tumorIds.has(inp.structs[i])) tv.push(i);
    if (tv.length) {
      tumorIdx = new PointIndex(boundary(inp.vol, tv).map((i) => G.pos(i)), 6);
      tumorC.push(centroidOf(G, tv));
    }
  }
  const inTumor = (p: Vec3) => {
    if (!inp.structs || !tumorIds.size) return false;
    const i = G.idx(p);
    return i >= 0 && tumorIds.has(inp.structs[i]);
  };
  const defById = (id: string) => defsById.get(id)!;
  for (const st of structures) {
    if (st.source === 'imagem' || !st.pts) continue;
    const def = defById(st.id);
    const isTube = !st.mesh;
    if (isTube) {
      // estruturas superficiais à profundidade típica sob a pele
      if (def.skinDepth !== undefined || st.id.startsWith('mmn')) {
        st.pts = st.pts.map((p) => {
          const sk = toSkin(p);
          if (!sk) return p;
          if (def.skinDepth !== undefined) return sub(sk.q, mul(sk.dir, def.skinDepth));
          return sk.d > 12 || sk.d < 3 ? sub(sk.q, mul(sk.dir, 7)) : p;
        });
      }
      if (def.kind !== 'cartilagem' && def.kind !== 'víscera')
        st.pts = st.pts.map((p) => {
          const l = labelAt(p);
          if (l !== LABEL_BONE && l !== LABEL_AIR) return p;
          const q = softNear(p);
          if (!q) return p;
          st.conflicts++;
          return q;
        });
      // tumor: desloca para fora da superfície (ou só assinala)
      if (tumorIdx) {
        st.pts = st.pts.map((p) => {
          if (!inTumor(p)) return p;
          st.inTumor = true;
          if (inp.tumorDisplaces === false) return p;
          const c = tumorC[0], d = norm(sub(p, c));
          for (let t = 0; t < 80; t += 0.5) {
            const q = add(p, mul(d, t));
            if (!inTumor(q)) {
              st.displaced = true;
              return add(q, mul(d, 2));
            }
          }
          return p;
        });
      }
    } else if (st.pts[0] && inTumor(st.pts[0])) st.inTumor = true;
    if (tumorIdx) {
      let m = Infinity;
      const samples = st.mesh ? Array.from({ length: st.mesh.positions.length / 3 }, (_, i) => [st.mesh!.positions[3 * i], st.mesh!.positions[3 * i + 1], st.mesh!.positions[3 * i + 2]] as Vec3) : st.pts;
      for (let i = 0; i < samples.length; i++) {
        const n = tumorIdx.nearest(samples[i], 40);
        if (n) m = Math.min(m, Math.max(0, n.d - (st.mesh ? 0 : st.r?.[i] ?? 0)));
      }
      st.tumorMinMm = st.inTumor ? 0 : Number.isFinite(m) ? m : null;
    }
    // incerteza: relação (fixa) ou atlas (cresce com a distância às âncoras)
    const rel = relSigma.get(st.id);
    st.sigma = st.pts.map((p) => {
      if (rel !== undefined) return rel;
      const n = anchorIdx.nearest(p, 120);
      return Math.min(20, def.sigma0 + 0.06 * (n ? n.d : 120));
    });
    if (st.mesh && rel === undefined) {
      const n = anchorIdx.nearest(st.pts[0], 120);
      st.sigma = [Math.min(20, def.sigma0 + 0.06 * (n ? n.d : 120))];
    }
    st.sigmaMm = Math.max(...st.sigma);
  }
  // tumor nas estruturas da imagem (distância)
  if (tumorIdx)
    for (const st of structures)
      if (st.source === 'imagem' && st.pts) {
        let m = Infinity;
        for (const p of st.pts) {
          const n = tumorIdx.nearest(p, 40);
          if (n) m = Math.min(m, n.d);
        }
        st.tumorMinMm = Number.isFinite(m) ? m : null;
      }
  const missingKey = lms.filter((l) => !l.pos && ['Me', 'GoR', 'GoL', 'Hy', 'Cr'].includes(l.key)).map((l) => l.name);
  if (missingKey.length) warnings.push(`Marcos principais em falta (estimados pelo atlas): ${missingKey.join('; ')}.`);
  if (!imageAnchors.length) warnings.push('Sem estruturas segmentadas a ancorar o modelo: só marcos ósseos/pele — incerteza maior. Corra a IA (vasos, músculos, glândulas) para o melhorar.');
  return { landmarks: lms, structures, anchors: used.length + pairsS.length, imageAnchors: [...new Set(imageAnchors)], looMeanMm: looMean, looMaxMm: looMax, warp, warnings };
}

/** Voxels de uma estrutura do modelo (tubo: esferas ao longo da linha; malha: preenchimento por colunas). */
export function modelStructureVoxels(g: ModelInput['vol'], st: ModelStructure): number[] {
  const G = new Grid(g);
  const set = new Set<number>();
  if (st.mesh) {
    const P = st.mesh.positions, I = st.mesh.indices;
    let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < P.length; i += 3)
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], P[i + a]);
        hi[a] = Math.max(hi[a], P[i + a]);
      }
    const sp = g.spacing, o = g.origin;
    for (let j = Math.floor((lo[1] - o[1]) / sp[1]); j <= Math.ceil((hi[1] - o[1]) / sp[1]); j++)
      for (let i = Math.floor((lo[0] - o[0]) / sp[0]); i <= Math.ceil((hi[0] - o[0]) / sp[0]); i++) {
        const x = o[0] + i * sp[0], y = o[1] + j * sp[1];
        const zs: number[] = [];
        for (let t = 0; t < I.length; t += 3) {
          const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
          const d = (P[b + 1] - P[c + 1]) * (P[a] - P[c]) + (P[c] - P[b]) * (P[a + 1] - P[c + 1]);
          if (Math.abs(d) < 1e-9) continue;
          const l1 = ((P[b + 1] - P[c + 1]) * (x - P[c]) + (P[c] - P[b]) * (y - P[c + 1])) / d;
          const l2 = ((P[c + 1] - P[a + 1]) * (x - P[c]) + (P[a] - P[c]) * (y - P[c + 1])) / d;
          const l3 = 1 - l1 - l2;
          if (l1 < 0 || l2 < 0 || l3 < 0) continue;
          zs.push(l1 * P[a + 2] + l2 * P[b + 2] + l3 * P[c + 2]);
        }
        zs.sort((a, b) => a - b);
        for (let q = 0; q + 1 < zs.length; q += 2)
          for (let z = zs[q]; z <= zs[q + 1]; z += sp[2]) {
            const id = G.idx([x, y, z]);
            if (id >= 0) set.add(id);
          }
      }
  } else if (st.pts) {
    const pts = resample(st.pts, 1);
    pts.forEach((p, i) => {
      const r = Math.max(1, st.r?.[Math.min(st.r.length - 1, Math.round((i * (st.r.length - 1)) / Math.max(1, pts.length - 1)))] ?? 1.5);
      const R = Math.ceil(r / Math.min(...g.spacing));
      for (let dk = -R; dk <= R; dk++)
        for (let dj = -R; dj <= R; dj++)
          for (let di = -R; di <= R; di++) {
            const q: Vec3 = [p[0] + di * g.spacing[0], p[1] + dj * g.spacing[1], p[2] + dk * g.spacing[2]];
            if (dist(q, p) > r) continue;
            const id = G.idx(q);
            if (id >= 0) set.add(id);
          }
    });
  }
  return [...set];
}
