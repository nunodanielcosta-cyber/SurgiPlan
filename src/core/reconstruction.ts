/**
 * Reconstrução: catálogo de retalhos pediculados e livres, análise do defeito,
 * alcance (arco de rotação) geodésico a partir do pivô e distância aos vasos recetores.
 *
 * Os valores do catálogo são referências típicas da literatura e variam com o doente —
 * são editáveis na interface e servem apenas de apoio ao planeamento.
 */
import type { Diff } from './edits';
import { LABEL_AIR, LABEL_BONE, LABEL_NONE, LABEL_SKIN } from './labels';
import { chamferDistance } from './segmentation';
import type { Vec3, Volume } from './volume';

export type PivotRule =
  | 'clavicula-media' // peitoral maior
  | 'fossa-supraclavicular' // supraclavicular
  | 'facial-mandibula' // submentoniano
  | 'paraesternal' // deltopeitoral
  | 'manual';

export interface PedicledFlap {
  key: string;
  name: string;
  vessel: string;
  pivot: PivotRule;
  pivotHint: string;
  /** distância pivô → bordo proximal da ilha (mm) */
  pedicleMm: number;
  /** dimensões máximas da ilha (mm) */
  paddleW: number;
  paddleL: number;
  components: string;
  reach: string;
  notes: string;
}

export interface FreeFlap {
  key: string;
  name: string;
  vessel: string;
  pedicleMm: number;
  arteryMm: string;
  paddle: string;
  bone?: string;
  /** volume típico de partes moles que fornece (cm³): [mín, máx] */
  bulk: [number, number];
  notes: string;
}

export const PEDICLED_FLAPS: PedicledFlap[] = [
  {
    key: 'pmmc', name: 'Grande peitoral (miocutâneo)', vessel: 'a. toracoacromial (ramo peitoral) ± a. torácica lateral', pivot: 'clavicula-media',
    pivotHint: 'Ponto médio da clavícula', pedicleMm: 140, paddleW: 100, paddleL: 120,
    components: 'músculo ± pele ± (costela/5.º arco)', reach: 'cavidade oral, orofaringe, hipofaringe, pescoço, parótida; limite habitual no arco zigomático',
    notes: 'Volumoso; pedículo sob a pele da clavícula (túnel largo). Ilha paraesternal/inframamária: na mulher atenção à mama. Peso e gravidade tendem a descer o retalho.',
  },
  {
    key: 'scaif', name: 'Supraclavicular em ilha', vessel: 'a. supraclavicular (ramo da a. cervical transversa)', pivot: 'fossa-supraclavicular',
    pivotHint: 'Triângulo ECM–clavícula–VJE, ~2 cm acima da clavícula', pedicleMm: 50, paddleW: 80, paddleL: 220,
    components: 'fasciocutâneo fino', reach: 'pescoço, face inferior, parótida, cavidade oral, faringe (tubulizado)',
    notes: 'Fino e maleável. Confirmar a artéria com Doppler; cautela após esvaziamento do nível V/irradiação. Desepitelizar a porção proximal se tunelizado.',
  },
  {
    key: 'submental', name: 'Submentoniano em ilha', vessel: 'a. submentoniana (ramo da a. facial)', pivot: 'facial-mandibula',
    pivotHint: 'A. facial no bordo inferior da mandíbula (incisura antegonial)', pedicleMm: 60, paddleW: 60, paddleL: 120,
    components: 'fasciocutâneo ± ventre anterior do digástrico/milo-hioideu', reach: 'face inferior e média, lábios, cavidade oral, orofaringe; até ao lóbulo da orelha',
    notes: 'Largura limitada ao teste de pinça. Evitar se houver doença no nível I (risco de transferir metástases ocultas). Pele com pelo no homem.',
  },
  {
    key: 'dp', name: 'Deltopeitoral', vessel: 'perfurantes da a. mamária interna (2.º–3.º EIC)', pivot: 'paraesternal',
    pivotHint: '2.º–3.º espaço intercostal paraesternal', pedicleMm: 0, paddleW: 100, paddleL: 220,
    components: 'fasciocutâneo', reach: 'pescoço, faringostoma; face inferior com autonomização (delay)',
    notes: 'Extensão sobre o deltoide requer autonomização; 2.º tempo para secção do pedículo se não tubulizado.',
  },
  {
    key: 'trap', name: 'Trapézio inferior em ilha', vessel: 'a. cervical transversa / dorsal da escápula', pivot: 'manual',
    pivotHint: 'Base posterior do pescoço (bordo anterior do trapézio, origem da a. cervical transversa)', pedicleMm: 120, paddleW: 80, paddleL: 200,
    components: 'músculo ± pele', reach: 'base do crânio lateral, occipital, região temporal, pescoço posterior',
    notes: 'Decúbito lateral/ventral para colheita. Verificar a a. cervical transversa (esvaziamento prévio do nível V).',
  },
  {
    key: 'temporal', name: 'Músculo temporal', vessel: 'aa. temporais profundas', pivot: 'manual',
    pivotHint: 'Arco zigomático / apófise coronoide', pedicleMm: 0, paddleW: 70, paddleL: 110,
    components: 'músculo ± fáscia (± osso da calote)', reach: 'órbita, maxila, palato, nasofaringe/orofaringe lateral, base do crânio',
    notes: 'Remover o arco zigomático aumenta o alcance ~1–2 cm. Depressão temporal (preencher).',
  },
  {
    key: 'tpf', name: 'Fáscia temporoparietal', vessel: 'a. temporal superficial', pivot: 'manual',
    pivotHint: 'Pré-auricular, ao nível do trago', pedicleMm: 30, paddleW: 100, paddleL: 120,
    components: 'fáscia fina vascularizada (± pele com pelo, ± osso)', reach: 'orelha, órbita, face média, base do crânio',
    notes: 'Necessita de enxerto de pele. Risco do ramo frontal do nervo facial.',
  },
  {
    key: 'forehead', name: 'Frontal paramediano', vessel: 'a. supratroclear', pivot: 'manual',
    pivotHint: 'Sobrancelha medial, ~1,5–2 cm da linha média', pedicleMm: 30, paddleW: 45, paddleL: 70,
    components: 'cutâneo (± músculo frontal)', reach: 'pirâmide nasal até à columela; canto medial',
    notes: 'Pedículo de 1–1,5 cm; secção do pedículo às 3 semanas. Usar molde do defeito (subunidades).',
  },
  {
    key: 'nasolabial', name: 'Nasogeniano', vessel: 'a. angular / perfurantes da a. facial', pivot: 'manual',
    pivotHint: 'Base da asa nasal (superior) ou comissura (inferior)', pedicleMm: 10, paddleW: 25, paddleL: 60,
    components: 'cutâneo / subcutâneo', reach: 'asa nasal, lábio superior, pavimento anterior da boca (interpolado)',
    notes: 'Cicatriz no sulco nasogeniano. Bilateral para pavimento anterior.',
  },
  {
    key: 'ld', name: 'Grande dorsal pediculado', vessel: 'a. toracodorsal', pivot: 'manual',
    pivotHint: 'Axila (entrada do pedículo toracodorsal)', pedicleMm: 100, paddleW: 100, paddleL: 250,
    components: 'músculo ± pele', reach: 'pescoço, couro cabeludo posterior/occipital, face inferior (túnel sob o peitoral)',
    notes: 'Alcance limitado na face; habitualmente preferido como retalho livre.',
  },
];

export const FREE_FLAPS: FreeFlap[] = [
  { key: 'rfff', name: 'Antebraço radial', vessel: 'a. radial + v. cefálica/comitantes', pedicleMm: 180, arteryMm: '2,5–3', paddle: 'até 10 × 20 cm, fino', bone: 'rádio até 10 cm (≤40 % da circunferência)', bulk: [5, 40], notes: 'Teste de Allen. Ideal para língua parcial, pavimento, palato mole, faringe.' },
  { key: 'alt', name: 'Anterolateral da coxa (ALT)', vessel: 'ramo descendente da a. circunflexa femoral lateral', pedicleMm: 120, arteryMm: '2–2,5', paddle: 'até 8 × 25 cm (encerramento primário ≤ 8–9 cm)', bulk: [30, 250], notes: 'Espessura variável (IMC); pode incluir vasto lateral. Glossectomia total, faringolaringectomia, defeitos de pele.' },
  { key: 'fibula', name: 'Fíbula', vessel: 'a. e vv. peroneais', pedicleMm: 60, arteryMm: '1,5–2,5', paddle: 'até 4 × 15 cm', bone: 'até 25 cm (osteotomias para mandíbula/maxila); permite implantes', bulk: [5, 40], notes: 'Angio-TC/Doppler das pernas. Pedículo alonga-se com dissecção subperióstea distal.' },
  { key: 'scapula', name: 'Escápula / paraescapular', vessel: 'a. circunflexa da escápula / angular (subescapular)', pedicleMm: 80, arteryMm: '2,5–4', paddle: 'até 10 × 20 cm (2 ilhas)', bone: 'bordo lateral até 14 cm + ponta', bulk: [30, 200], notes: 'Útil em idosos/doença vascular periférica; quimérico. Decúbito lateral.' },
  { key: 'dcia', name: 'Crista ilíaca (DCIA)', vessel: 'a. circunflexa ilíaca profunda', pedicleMm: 70, arteryMm: '2–3', paddle: 'pele pouco fiável; músculo oblíquo interno', bone: 'até 16 cm, altura excelente', bulk: [20, 80], notes: 'Altura óssea para implantes; morbilidade na marcha/hérnia.' },
  { key: 'ldf', name: 'Grande dorsal (livre)', vessel: 'a. toracodorsal', pedicleMm: 100, arteryMm: '2,5–4', paddle: 'até 25 × 35 cm', bulk: [100, 600], notes: 'Grandes defeitos/couro cabeludo; pode associar escápula (subescapular).' },
  { key: 'ram', name: 'Reto abdominal', vessel: 'a. epigástrica inferior profunda', pedicleMm: 120, arteryMm: '2,5–3,5', paddle: 'até 15 × 30 cm', bulk: [80, 500], notes: 'Volumoso: maxilectomia total/órbita, base do crânio.' },
  { key: 'msap', name: 'Perfurante da sural medial', vessel: 'a. sural medial', pedicleMm: 110, arteryMm: '1,5–2', paddle: 'até 7 × 15 cm, fino', bulk: [5, 35], notes: 'Alternativa fina ao antebraço radial com morbilidade dadora menor.' },
];

// ---------------------------------------------------------------- análise do defeito
export interface DefectAnalysis {
  volumeCm3: number;
  centroid: Vec3;
  /** pele removida: área (cm²) e dimensões principais (mm) */
  skinAreaCm2: number;
  skinLengthMm: number;
  skinWidthMm: number;
  /** superfície mucosa (tecido removido adjacente à via aérea/cavidade) */
  mucosaAreaCm2: number;
  boneVolumeCm3: number;
  /** maior dimensão do osso removido (mm): aproximação do comprimento do segmento */
  boneLengthMm: number;
  throughAndThrough: boolean;
  side: 'dta.' | 'esq.' | 'mediano';
  /** índices dos voxels do defeito (removidos) */
  voxels: Int32Array;
}

const idx3 = (v: Volume, i: number): Vec3 => {
  const [nx, ny] = v.dims;
  return [i % nx, Math.floor(i / nx) % ny, Math.floor(i / (nx * ny))];
};
const world = (v: Volume, i: number): Vec3 => {
  const [a, b, c] = idx3(v, i);
  return [v.origin[0] + a * v.spacing[0], v.origin[1] + b * v.spacing[1], v.origin[2] + c * v.spacing[2]];
};

/** Eixos principais (PCA) de uma nuvem de pontos: centro, vetores (ordenados por variância). */
function pca(pts: Vec3[]): { c: Vec3; axes: Vec3[] } {
  const n = pts.length;
  const c: Vec3 = [0, 0, 0];
  for (const p of pts) for (let a = 0; a < 3; a++) c[a] += p[a] / n;
  const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const p of pts) {
    const d = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[a * 3 + b] += d[a] * d[b];
  }
  // iteração de potência com deflação
  const axes: Vec3[] = [];
  const M = C.slice();
  for (let k = 0; k < 3; k++) {
    let v: Vec3 = k === 0 ? [1, 0.3, 0.2] : k === 1 ? [0.2, 1, 0.3] : [0.3, 0.2, 1];
    let lam = 0;
    for (let it = 0; it < 60; it++) {
      const w: Vec3 = [M[0] * v[0] + M[1] * v[1] + M[2] * v[2], M[3] * v[0] + M[4] * v[1] + M[5] * v[2], M[6] * v[0] + M[7] * v[1] + M[8] * v[2]];
      // ortogonaliza em relação aos eixos anteriores
      for (const a of axes) {
        const d = w[0] * a[0] + w[1] * a[1] + w[2] * a[2];
        for (let q = 0; q < 3; q++) w[q] -= d * a[q];
      }
      lam = Math.hypot(...w);
      if (lam < 1e-12) break;
      v = [w[0] / lam, w[1] / lam, w[2] / lam];
    }
    if (lam < 1e-12) {
      // eixo degenerado: qualquer vetor ortogonal
      const a0 = axes[0] ?? [1, 0, 0];
      const a1 = axes[1];
      v = a1 ? [a0[1] * a1[2] - a0[2] * a1[1], a0[2] * a1[0] - a0[0] * a1[2], a0[0] * a1[1] - a0[1] * a1[0]] : Math.abs(a0[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      for (const a of axes) {
        const d = v[0] * a[0] + v[1] * a[1] + v[2] * a[2];
        for (let q = 0; q < 3; q++) v[q] -= d * a[q];
      }
      const l = Math.hypot(...v) || 1;
      v = [v[0] / l, v[1] / l, v[2] / l];
    }
    axes.push(v);
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[a * 3 + b] -= lam * v[a] * v[b];
  }
  return { c, axes };
}

/** Área projetada (mm²) e extensões de uma nuvem de pontos "em placa" (pele removida). */
function sheetMetrics(pts: Vec3[], cell: number): { area: number; length: number; width: number } {
  if (pts.length < 3) return { area: pts.length * cell * cell, length: 0, width: 0 };
  const { c, axes } = pca(pts);
  const uv = pts.map((p) => {
    const d = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    return [d[0] * axes[0][0] + d[1] * axes[0][1] + d[2] * axes[0][2], d[0] * axes[1][0] + d[1] * axes[1][1] + d[2] * axes[1][2]];
  });
  const occ = new Set<string>();
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [u, v] of uv) {
    occ.add(`${Math.round(u / cell)},${Math.round(v / cell)}`);
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  return { area: occ.size * cell * cell, length: u1 - u0 + cell, width: v1 - v0 + cell };
}

/** Analisa o defeito criado por uma (ou várias) alterações de ressecção. */
export function analyzeDefect(v: Volume, labelsNow: Uint8Array, diffs: Diff[], midX: number): DefectAnalysis | null {
  const removed = new Map<number, number>(); // índice → label original
  for (const d of diffs)
    for (let q = 0; q < d.indices.length; q++) {
      const i = d.indices[q];
      if (!removed.has(i)) removed.set(i, d.before[q]);
    }
  const vox: number[] = [];
  for (const [i, before] of removed) if (before !== LABEL_NONE && before !== LABEL_AIR && labelsNow[i] === LABEL_NONE) vox.push(i);
  if (!vox.length) return null;
  const [nx, ny, nz] = v.dims;
  const s = v.spacing[0];
  const vv = (s * s * s) / 1000;
  const skin: Vec3[] = [], bone: Vec3[] = [], mucosa: Vec3[] = [];
  const c: Vec3 = [0, 0, 0];
  for (const i of vox) {
    const p = world(v, i);
    for (let a = 0; a < 3; a++) c[a] += p[a] / vox.length;
    const b = removed.get(i)!;
    if (b === LABEL_SKIN) skin.push(p);
    else if (b === LABEL_BONE) bone.push(p);
    // superfície mucosa: voxel removido vizinho de ar interno (cavidade/via aérea)
    const [x, y, z] = idx3(v, i);
    if (b !== LABEL_SKIN && x > 0 && y > 0 && z > 0 && x < nx - 1 && y < ny - 1 && z < nz - 1) {
      for (const o of [1, -1, nx, -nx, nx * ny, -nx * ny]) {
        if (labelsNow[i + o] === LABEL_AIR) {
          mucosa.push(p);
          break;
        }
      }
    }
  }
  const sk = sheetMetrics(skin, Math.max(1, s));
  const mu = sheetMetrics(mucosa, Math.max(1, s));
  let boneLen = 0;
  if (bone.length > 3) {
    const { c: bc, axes } = pca(bone);
    let lo = Infinity, hi = -Infinity;
    for (const p of bone) {
      const t = (p[0] - bc[0]) * axes[0][0] + (p[1] - bc[1]) * axes[0][1] + (p[2] - bc[2]) * axes[0][2];
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
    }
    boneLen = hi - lo + s;
  }
  const dx = c[0] - midX;
  return {
    volumeCm3: vox.length * vv,
    centroid: c,
    skinAreaCm2: skin.length ? sk.area / 100 : 0,
    skinLengthMm: sk.length,
    skinWidthMm: sk.width,
    mucosaAreaCm2: mucosa.length ? mu.area / 100 : 0,
    boneVolumeCm3: bone.length * vv,
    boneLengthMm: boneLen,
    throughAndThrough: skin.length > 0 && mucosa.length > 20,
    // LPS: x positivo = esquerda do doente
    side: Math.abs(dx) < 10 ? 'mediano' : dx > 0 ? 'esq.' : 'dta.',
    voxels: Int32Array.from(vox),
  };
}

// ---------------------------------------------------------------- recomendações
export interface Suggestion {
  flap: string;
  kind: 'livre' | 'pediculado';
  why: string;
}

export function suggestReconstruction(d: DefectAnalysis): Suggestion[] {
  const s: Suggestion[] = [];
  const softVol = d.volumeCm3 - d.boneVolumeCm3;
  if (d.boneLengthMm >= 30) {
    s.push({ flap: 'Fíbula', kind: 'livre', why: `segmento ósseo de ${Math.round(d.boneLengthMm)} mm; permite osteotomias e implantes` });
    if (d.throughAndThrough) s.push({ flap: 'Fíbula + 2.º retalho (ALT ou antebraço radial)', kind: 'livre', why: 'defeito transfixivo (pele + mucosa) com osso' });
    s.push({ flap: 'Escápula (ponta/bordo lateral)', kind: 'livre', why: 'alternativa com doença vascular dos membros inferiores ou idosos' });
    s.push({ flap: 'Crista ilíaca (DCIA)', kind: 'livre', why: 'altura óssea para reabilitação com implantes' });
    s.push({ flap: 'Grande peitoral + placa de reconstrução', kind: 'pediculado', why: 'se a microcirurgia não for possível (risco de exposição da placa, sobretudo anterior)' });
  } else if (softVol <= 40) {
    s.push({ flap: 'Antebraço radial', kind: 'livre', why: `defeito de ${softVol.toFixed(0)} cm³: retalho fino e maleável` });
    s.push({ flap: 'Perfurante da sural medial', kind: 'livre', why: 'fino, alternativa ao antebraço radial' });
    s.push({ flap: 'Submentoniano ou supraclavicular', kind: 'pediculado', why: 'sem microcirurgia, se o alcance for suficiente (sem doença no nível I para o submentoniano)' });
    if (d.skinAreaCm2 > 0 && d.skinAreaCm2 < 12) s.push({ flap: 'Retalho local (avanço/rotação/romboide)', kind: 'pediculado', why: `pele de ${d.skinAreaCm2.toFixed(0)} cm² — ver a simulação de retalhos locais` });
  } else if (softVol <= 200) {
    s.push({ flap: 'ALT', kind: 'livre', why: `defeito de ${softVol.toFixed(0)} cm³: volume adequado e pedículo longo` });
    s.push({ flap: 'Grande peitoral', kind: 'pediculado', why: 'alternativa fiável; volume e cobertura dos grandes vasos' });
    s.push({ flap: 'Supraclavicular', kind: 'pediculado', why: 'se a necessidade de volume for moderada' });
  } else {
    s.push({ flap: 'Reto abdominal ou grande dorsal', kind: 'livre', why: `defeito volumoso (${softVol.toFixed(0)} cm³)` });
    s.push({ flap: 'ALT com vasto lateral', kind: 'livre', why: 'quimérico para preencher o espaço morto' });
    s.push({ flap: 'Grande peitoral', kind: 'pediculado', why: 'se o alcance for suficiente' });
  }
  if (d.throughAndThrough && d.boneLengthMm < 30) s.push({ flap: 'Retalho dobrado (ALT/antebraço radial) ou dois retalhos', kind: 'livre', why: 'forro mucoso e cobertura cutânea' });
  return s;
}

// ---------------------------------------------------------------- geodésicas na malha da pele
export interface Mesh {
  positions: Float32Array;
  indices: Uint32Array;
  normals?: Float32Array;
}

/** Distância geodésica aproximada (Dijkstra nas arestas) desde um vértice; Infinity onde > maxDist. */
export function geodesicFrom(mesh: Mesh, start: number, maxDist = Infinity): Float32Array {
  const P = mesh.positions, I = mesh.indices;
  const nv = P.length / 3;
  // adjacência CSR
  const deg = new Int32Array(nv + 1);
  for (let t = 0; t < I.length; t += 3)
    for (let e = 0; e < 3; e++) {
      deg[I[t + e] + 1] += 2;
    }
  for (let i = 0; i < nv; i++) deg[i + 1] += deg[i];
  const adj = new Int32Array(deg[nv]);
  const fill = deg.slice(0, nv);
  for (let t = 0; t < I.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const a = I[t + e], b = I[t + ((e + 1) % 3)], c = I[t + ((e + 2) % 3)];
      adj[fill[a]++] = b;
      adj[fill[a]++] = c;
    }
  const dist = new Float64Array(nv).fill(Infinity);
  const done = new Uint8Array(nv);
  // heap binário (índices de vértice), com entradas repetidas (lazy)
  let hv = new Int32Array(1024), hd = new Float64Array(1024), hn = 0;
  const push = (v: number, d: number) => {
    if (hn === hv.length) {
      const nv2 = new Int32Array(hn * 2); nv2.set(hv); hv = nv2;
      const nd = new Float64Array(hn * 2); nd.set(hd); hd = nd;
    }
    let i = hn++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hd[p] <= d) break;
      hv[i] = hv[p]; hd[i] = hd[p]; i = p;
    }
    hv[i] = v; hd[i] = d;
  };
  const pop = (): number => {
    const top = hv[0];
    const lv = hv[--hn], ld = hd[hn];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= hn) break;
      if (c + 1 < hn && hd[c + 1] < hd[c]) c++;
      if (hd[c] >= ld) break;
      hv[i] = hv[c]; hd[i] = hd[c]; i = c;
    }
    hv[i] = lv; hd[i] = ld;
    return top;
  };
  dist[start] = 0;
  push(start, 0);
  while (hn) {
    const d0 = hd[0];
    const u = pop();
    if (done[u]) continue;
    done[u] = 1;
    if (d0 > maxDist) {
      dist[u] = Infinity;
      break;
    }
    const ux = P[3 * u], uy = P[3 * u + 1], uz = P[3 * u + 2];
    for (let q = deg[u]; q < deg[u + 1]; q++) {
      const w = adj[q];
      const nd = d0 + Math.hypot(P[3 * w] - ux, P[3 * w + 1] - uy, P[3 * w + 2] - uz);
      if (!done[w] && nd < dist[w]) {
        dist[w] = nd;
        push(w, nd);
      }
    }
  }
  // correção dentro dos triângulos (fonte virtual por desdobramento planar): reduz o excesso
  // do caminho pelas arestas (até ~40 % numa grelha) para poucos %
  const nt = I.length / 3;
  const order = new Int32Array(nt);
  const key = new Float64Array(nt);
  for (let t = 0; t < nt; t++) {
    order[t] = t;
    key[t] = Math.min(dist[I[3 * t]], dist[I[3 * t + 1]], dist[I[3 * t + 2]]);
  }
  order.sort((a, b) => key[a] - key[b]);
  for (let pass = 0; pass < 3; pass++)
    for (const t of order) {
      if (!Number.isFinite(key[t])) break;
      for (let e = 0; e < 3; e++) {
        const a = I[3 * t + e], b = I[3 * t + ((e + 1) % 3)], c = I[3 * t + ((e + 2) % 3)];
        const da = dist[a], db = dist[b];
        if (!Number.isFinite(da) || !Number.isFinite(db)) continue;
        const ex = P[3 * b] - P[3 * a], ey = P[3 * b + 1] - P[3 * a + 1], ez = P[3 * b + 2] - P[3 * a + 2];
        const L = Math.hypot(ex, ey, ez);
        if (L < 1e-9) continue;
        const ux = ex / L, uy = ey / L, uz = ez / L;
        const qx = P[3 * c] - P[3 * a], qy = P[3 * c + 1] - P[3 * a + 1], qz = P[3 * c + 2] - P[3 * a + 2];
        const cx = qx * ux + qy * uy + qz * uz;
        const cy = Math.hypot(qx - cx * ux, qy - cx * uy, qz - cx * uz);
        const sx = (da * da - db * db + L * L) / (2 * L);
        const sy2 = da * da - sx * sx;
        if (sy2 < 0) continue;
        const sy = -Math.sqrt(sy2);
        // a reta S→c tem de atravessar o segmento ab
        const tcross = sx + ((cx - sx) * (0 - sy)) / (cy - sy);
        if (tcross < 0 || tcross > L) continue;
        const cand = Math.hypot(cx - sx, cy - sy);
        if (cand < dist[c]) dist[c] = cand;
      }
    }
  const out = new Float32Array(nv);
  for (let i = 0; i < nv; i++) out[i] = dist[i] <= maxDist ? dist[i] : Infinity;
  return out;
}

export function nearestVertex(mesh: Mesh, p: Vec3): number {
  const P = mesh.positions;
  let best = -1, bd = Infinity;
  for (let i = 0; i < P.length / 3; i++) {
    const d = (P[3 * i] - p[0]) ** 2 + (P[3 * i + 1] - p[1]) ** 2 + (P[3 * i + 2] - p[2]) ** 2;
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}

// ---------------------------------------------------------------- pivô
export interface PivotResult {
  point: Vec3;
  how: string;
}

/** Estima o pivô do retalho a partir das estruturas segmentadas (null se faltarem marcos). */
export function estimatePivot(
  rule: PivotRule,
  v: Volume,
  structs: Uint8Array,
  names: Map<number, string>,
  side: 'dta.' | 'esq.',
  midX: number,
): PivotResult | null {
  const sideOk = (x: number) => (side === 'esq.' ? x > midX : x < midX);
  const collect = (re: RegExp): Vec3[] => {
    const ids = new Set([...names].filter(([, n]) => re.test(n)).map(([id]) => id));
    if (!ids.size) return [];
    const out: Vec3[] = [];
    for (let i = 0; i < structs.length; i++) if (ids.has(structs[i])) {
      const p = world(v, i);
      if (sideOk(p[0])) out.push(p);
    }
    return out;
  };
  const mean = (ps: Vec3[]): Vec3 => {
    const c: Vec3 = [0, 0, 0];
    for (const p of ps) for (let a = 0; a < 3; a++) c[a] += p[a] / ps.length;
    return c;
  };
  if (rule === 'clavicula-media' || rule === 'fossa-supraclavicular' || rule === 'paraesternal') {
    const cl = collect(/clav[ií]cula/i);
    if (cl.length < 10) return null;
    const c = mean(cl);
    if (rule === 'clavicula-media') return { point: c, how: 'ponto médio da clavícula' };
    if (rule === 'fossa-supraclavicular') return { point: [c[0], c[1], c[2] + 20], how: '2 cm acima do ponto médio da clavícula (fossa supraclavicular)' };
    // extremidade medial da clavícula, 3 cm abaixo (2.º EIC paraesternal)
    let med = cl[0];
    for (const p of cl) if (Math.abs(p[0] - midX) < Math.abs(med[0] - midX)) med = p;
    return { point: [med[0], med[1], med[2] - 30], how: '2.º espaço intercostal paraesternal (3 cm abaixo da articulação esternoclavicular)' };
  }
  if (rule === 'facial-mandibula') {
    const m = collect(/^mand[ií]bula$/i).filter((p) => Math.abs(p[0] - midX) > 25);
    if (m.length < 10) return null;
    // bordo inferior: 10 % mais inferiores do corpo/ângulo desse lado, depois o terço anterior desses
    const zs = m.map((p) => p[2]).sort((a, b) => a - b);
    const zCut = zs[Math.floor(zs.length * 0.1)];
    const low = m.filter((p) => p[2] <= zCut);
    const ys = low.map((p) => p[1]).sort((a, b) => a - b);
    // incisura antegonial ≈ a meio do bordo inferior (em y)
    const yMid = ys[Math.floor(ys.length / 2)];
    const sel = low.filter((p) => Math.abs(p[1] - yMid) < 8);
    return { point: mean(sel.length ? sel : low), how: 'a. facial no bordo inferior da mandíbula (incisura antegonial)' };
  }
  return null;
}

// ---------------------------------------------------------------- alcance
export interface ReachResult {
  /** distância necessária pivô → ponto mais distante do defeito (mm) */
  neededMm: number;
  /** geodésica (sobre a pele) e reta (túnel profundo) */
  geodesicMm: number;
  straightMm: number;
  /** alcance máximo do retalho (pedículo + ilha) */
  availableMm: number;
  ok: boolean;
  farthest: Vec3;
  /** distância (mm) do bordo distal da ilha ao pivô a desenhar na zona dadora */
  designDistalMm: number;
}

/**
 * Alcance de um retalho pediculado. O arco de rotação tem de chegar ao ponto do defeito mais afastado
 * do pivô, com folga para a rotação/tunelização (por omissão 15 mm).
 * geo = geodésicas desde o pivô na malha da pele (para o defeito à superfície);
 * para defeitos profundos usa-se a reta × 1,1 (trajeto em túnel).
 */
export function flapReach(
  v: Volume,
  pivot: Vec3,
  defect: DefectAnalysis,
  flap: { pedicleMm: number; paddleL: number },
  geo?: { mesh: Mesh; dist: Float32Array },
  slackMm = 15,
): ReachResult {
  let straight = 0, far: Vec3 = defect.centroid;
  for (const i of defect.voxels) {
    const p = world(v, i);
    const d = Math.hypot(p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]);
    if (d > straight) {
      straight = d;
      far = p;
    }
  }
  let geod = 0;
  if (geo) {
    // vértices da pele dentro (ou à beira) do defeito
    const [nx, ny, nz] = v.dims;
    const inDef = new Uint8Array(nx * ny * nz);
    for (const i of defect.voxels) inDef[i] = 1;
    const P = geo.mesh.positions;
    for (let q = 0; q < P.length / 3; q++) {
      const d = geo.dist[q];
      if (!Number.isFinite(d) || d <= geod) continue;
      const i = Math.round((P[3 * q] - v.origin[0]) / v.spacing[0]);
      const j = Math.round((P[3 * q + 1] - v.origin[1]) / v.spacing[1]);
      const k = Math.round((P[3 * q + 2] - v.origin[2]) / v.spacing[2]);
      let hit = false;
      for (let dk = -1; dk <= 1 && !hit; dk++)
        for (let dj = -1; dj <= 1 && !hit; dj++)
          for (let di = -1; di <= 1 && !hit; di++) {
            const a = i + di, b = j + dj, c = k + dk;
            if (a >= 0 && b >= 0 && c >= 0 && a < nx && b < ny && c < nz && inDef[a + nx * (b + ny * c)]) hit = true;
          }
      if (hit) geod = d;
    }
  }
  const needed = Math.max(geod, straight * 1.1) + slackMm;
  const available = flap.pedicleMm + flap.paddleL;
  return { neededMm: needed, geodesicMm: geod, straightMm: straight, availableMm: available, ok: needed <= available, farthest: far, designDistalMm: needed };
}

/** Triângulos cujos vértices têm todos distância ≤ maxD (zona alcançável); opcionalmente só o anel [minD, maxD]. */
export function reachZone(mesh: Mesh, dist: Float32Array, maxD: number, minD = -Infinity, lift = 0.6): Mesh & { normals: Float32Array } {
  const I = mesh.indices, P = mesh.positions, N = mesh.normals;
  const keep: number[] = [];
  for (let t = 0; t < I.length; t += 3) {
    const a = dist[I[t]], b = dist[I[t + 1]], c = dist[I[t + 2]];
    if (Math.max(a, b, c) <= maxD && Math.max(a, b, c) >= minD) keep.push(I[t], I[t + 1], I[t + 2]);
  }
  const remap = new Map<number, number>();
  const pos: number[] = [], nor: number[] = [];
  const idx = keep.map((v) => {
    let r = remap.get(v);
    if (r === undefined) {
      r = remap.size;
      remap.set(v, r);
      const n = N ? [N[3 * v], N[3 * v + 1], N[3 * v + 2]] : [0, 0, 0];
      pos.push(P[3 * v] + n[0] * lift, P[3 * v + 1] + n[1] * lift, P[3 * v + 2] + n[2] * lift);
      nor.push(n[0], n[1], n[2]);
    }
    return r;
  });
  return { positions: Float32Array.from(pos), normals: Float32Array.from(nor), indices: Uint32Array.from(idx) };
}

// ---------------------------------------------------------------- vasos recetores
export interface RecipientVessel {
  id: number;
  name: string;
  kind: 'artéria' | 'veia';
  distMm: number;
}

/** Distância mínima do defeito a cada vaso segmentado (uma só transformada de distância). */
export function recipientVessels(v: Volume, structs: Uint8Array, names: Map<number, string>, defect: DefectAnalysis, maxMm = 200): RecipientVessel[] {
  const seed = new Uint8Array(structs.length);
  for (const i of defect.voxels) seed[i] = 1;
  const dist = chamferDistance(seed, v.dims, v.spacing, maxMm);
  const best = new Map<number, number>();
  for (let i = 0; i < structs.length; i++) {
    const s = structs[i];
    if (!s) continue;
    const d = dist[i];
    if (d < (best.get(s) ?? Infinity)) best.set(s, d);
  }
  const out: RecipientVessel[] = [];
  for (const [id, d] of best) {
    const name = names.get(id) ?? '';
    if (/trajeto|nervo|tronco braquiocef|aorta|vertebral|subcl[aá]via|cava|carótida (comum|interna)/i.test(name)) continue;
    const art = /art[ée]ria|carótida externa|facial a|tiroideia superior|lingual|temporal superficial|cervical transversa/i.test(name);
    const vein = /veia|jugular/i.test(name);
    if (!art && !vein) continue;
    out.push({ id, name, kind: art ? 'artéria' : 'veia', distMm: Number.isFinite(d) ? d : Infinity });
  }
  return out.sort((a, b) => a.distMm - b.distMm);
}

/** Comprimento de pedículo necessário para um vaso recetor (distância + folga para a ansa sem tensão). */
export const pedicleNeeded = (distMm: number, slackMm = 20) => distMm + slackMm;
