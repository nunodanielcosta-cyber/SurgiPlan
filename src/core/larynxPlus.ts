/**
 * Laringe e hipofaringe — extensões: cartilagens automáticas e sinais de invasão, avaliação na RM
 * registada, mapa endoscópico, cirurgia transoral (TLM/TORS), laringectomias parciais passo a passo,
 * desenho do retalho para o defeito faríngeo, risco pela dose de radioterapia, registo de desfechos.
 *
 * Estimativas geométricas para apoio à decisão; os resultados com incerteza são sempre assinalados.
 */
import { LABEL_AIR, LABEL_BONE, LABEL_FAT, LABEL_SOFT } from './labels';
import { chamferDistance } from './segmentation';
import { findIds, sliceAt, voxPos, type LarynxFrame, type PharynxDefect, type ResectionKey, type Subsite, type TumorExtent } from './larynx';
import type { Vec3, Volume } from './volume';

type Names = Map<number, string>;
type Grid = Pick<Volume, 'dims' | 'spacing' | 'origin'>;
const f1 = (x: number) => x.toLocaleString('pt-PT', { maximumFractionDigits: 1 });
const f0 = (x: number) => x.toLocaleString('pt-PT', { maximumFractionDigits: 0 });
const median = (a: number[]) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const meanOf = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);

// ================================================================== 1 · cartilagens automáticas
export interface AutoCartilage {
  thyroid: number[];
  cricoid: number[];
  hyoid: number[];
  /** z (mm) das referências encontradas */
  thyroidZ: [number, number] | null;
  cricoidZ: [number, number] | null;
  hyoidZ: number | null;
  notes: string[];
}

/**
 * Encontra as cartilagens tiroide e cricoide (mesmo pouco ossificadas, ≥ 120 HU) e o hioide à volta do
 * lúmen laríngeo-traqueal: a cricoide é o anel completo mais alto; a tiroide, o escudo anterior com
 * lâminas laterais acima dela; o hioide, o osso em U à frente, acima da tiroide.
 */
export function autoCartilage(vol: Volume, labels: Uint8Array, midX: number): AutoCartilage {
  const [nx, ny, nz] = vol.dims, sp = vol.spacing, o = vol.origin;
  const notes: string[] = [];
  const i0 = Math.max(0, Math.floor((midX - 15 - o[0]) / sp[0])), i1 = Math.min(nx - 1, Math.ceil((midX + 15 - o[0]) / sp[0]));
  // lúmen por corte: ar junto à linha média
  const lum: ({ cx: number; cy: number; r: number } | null)[] = new Array(nz).fill(null);
  for (let k = 0; k < nz; k++) {
    let n = 0, sx = 0, sy = 0;
    for (let j = 0; j < ny; j++)
      for (let i = i0; i <= i1; i++)
        if (labels[i + nx * (j + ny * k)] === LABEL_AIR) {
          n++;
          sx += o[0] + i * sp[0];
          sy += o[1] + j * sp[1];
        }
    const area = n * sp[0] * sp[1];
    if (area >= 25 && area <= 700) lum[k] = { cx: sx / n, cy: sy / n, r: Math.sqrt(area / Math.PI) };
  }
  // trajeto contínuo a partir do corte mais baixo com lúmen
  let kStart = -1;
  for (let k = 0; k < nz; k++) if (lum[k]) {
    kStart = k;
    break;
  }
  const empty = { thyroid: [], cricoid: [], hyoid: [], thyroidZ: null, cricoidZ: null, hyoidZ: null };
  if (kStart < 0) return { ...empty, notes: ['Lúmen traqueal não encontrado (via aérea sem ar?).'] };
  let kEnd = kStart;
  for (let k = kStart + 1; k < nz; k++) {
    const a = lum[k], b = lum[kEnd];
    if (!a || !b || Math.abs(a.cy - b.cy) > 8 || Math.abs(a.cx - b.cx) > 8) {
      if (k - kEnd > Math.round(4 / sp[2])) break;
      continue;
    }
    kEnd = k;
  }
  const HU = 120, BINS = 24;
  type SliceInfo = { k: number; z: number; cov: number; post: number; ant: number; lat: number; idx: number[] };
  const info: SliceInfo[] = [];
  for (let k = kStart; k <= kEnd; k++) {
    const L = lum[k];
    if (!L) continue;
    const rMax = L.r + 13;
    const bins = new Uint8Array(BINS);
    const idx: number[] = [];
    let lat = 0;
    const ja = Math.max(0, Math.floor((L.cy - rMax - o[1]) / sp[1])), jb = Math.min(ny - 1, Math.ceil((L.cy + rMax - o[1]) / sp[1]));
    const ia = Math.max(0, Math.floor((L.cx - rMax - o[0]) / sp[0])), ib = Math.min(nx - 1, Math.ceil((L.cx + rMax - o[0]) / sp[0]));
    for (let j = ja; j <= jb; j++)
      for (let i = ia; i <= ib; i++) {
        const id = i + nx * (j + ny * k);
        if (labels[id] === LABEL_AIR || vol.data[id] < HU || vol.data[id] > 1600) continue;
        const dx = o[0] + i * sp[0] - L.cx, dy = o[1] + j * sp[1] - L.cy;
        const d = Math.hypot(dx, dy);
        if (d < L.r + 0.5 || d > rMax) continue;
        // ângulo 0 = anterior (−y), cresce para o lado esquerdo (+x)
        const a = (Math.atan2(dx, -dy) + 2 * Math.PI) % (2 * Math.PI);
        bins[Math.floor((a / (2 * Math.PI)) * BINS) % BINS] = 1;
        idx.push(id);
        lat = Math.max(lat, Math.abs(dx));
      }
    let cov = 0, post = 0, ant = 0;
    for (let b = 0; b < BINS; b++) {
      cov += bins[b];
      const ang = ((b + 0.5) / BINS) * 360;
      if (ang > 135 && ang < 225) post += bins[b];
      if (ang < 60 || ang > 300) ant += bins[b];
    }
    info.push({ k, z: o[2] + k * sp[2], cov: cov / BINS, post: post / (BINS / 4), ant: ant / (BINS / 3), lat, idx });
  }
  // cricoide: grupo contínuo mais alto de anéis completos
  const ring = info.filter((s) => s.cov >= 0.75 && s.post >= 0.6 && s.idx.length >= 8);
  let crTop = -1, crBot = -1;
  for (let q = ring.length - 1; q >= 0; q--) {
    if (crTop < 0) {
      crTop = crBot = ring[q].k;
      continue;
    }
    if (crBot - ring[q].k <= Math.round(3 / sp[2]) + 1) crBot = ring[q].k;
    else break;
  }
  const out: AutoCartilage = { ...empty, thyroid: [], cricoid: [], hyoid: [], notes };
  if (crTop < 0) {
    notes.push('Cricoide não encontrada (nenhum anel cartilagíneo completo à volta do lúmen).');
    return out;
  }
  for (const s of info) if (s.k >= crBot && s.k <= crTop) out.cricoid.push(...s.idx);
  out.cricoidZ = [o[2] + crBot * sp[2], o[2] + crTop * sp[2]];
  // tiroide: escudo anterior largo acima da cricoide (até 45 mm)
  const shield = info.filter((s) => s.k > crTop && s.z <= out.cricoidZ![1] + 45 && s.ant >= 0.5 && s.post < 0.6 && s.lat >= 10 && s.idx.length >= 6);
  if (shield.length) {
    let top = shield[0].k;
    for (const s of shield) if (s.k - top <= Math.round(4 / sp[2]) + 1) top = Math.max(top, s.k);
    for (const s of shield) if (s.k <= top) {
      // só o escudo (fora dele o que é anel completo é cricoide)
      out.thyroid.push(...s.idx);
    }
    out.thyroidZ = [shield[0].z, o[2] + top * sp[2]];
  } else notes.push('Cartilagem tiroide não encontrada acima da cricoide (pouco calcificada?).');
  // hioide: osso (≥ 250 HU) à frente do lúmen, 3–35 mm acima do topo da tiroide
  const zRef = out.thyroidZ ? out.thyroidZ[1] : out.cricoidZ[1] + 25;
  let bestK = -1, bestN = 0;
  const hyByK = new Map<number, number[]>();
  for (let k = Math.max(0, Math.round((zRef + 3 - o[2]) / sp[2])); k <= Math.min(nz - 1, Math.round((zRef + 35 - o[2]) / sp[2])); k++) {
    const L = lum[k] ?? lum[kEnd] ?? lum[crTop]!;
    const arr: number[] = [];
    for (let j = 0; j < ny; j++) {
      const y = o[1] + j * sp[1];
      if (y > L.cy - 2 || y < L.cy - 35) continue;
      for (let i = Math.max(0, Math.floor((midX - 25 - o[0]) / sp[0])); i <= Math.min(nx - 1, Math.ceil((midX + 25 - o[0]) / sp[0])); i++) {
        const id = i + nx * (j + ny * k);
        if (vol.data[id] >= 250 && labels[id] === LABEL_BONE) arr.push(id);
      }
    }
    hyByK.set(k, arr);
    if (arr.length > bestN) (bestN = arr.length), (bestK = k);
  }
  if (bestK >= 0 && bestN >= 6) {
    for (let k = bestK - Math.round(3 / sp[2]); k <= bestK + Math.round(3 / sp[2]); k++) out.hyoid.push(...(hyByK.get(k) ?? []));
    out.hyoidZ = o[2] + bestK * sp[2];
  } else notes.push('Hioide não encontrado acima da tiroide.');
  return out;
}

export interface CartilageSign {
  cartilage: string;
  /** HU médio da parte da cartilagem mais próxima do tumor e do ponto simétrico (espelho) */
  nearHU: number;
  mirrorHU: number;
  sign: 'esclerose' | 'lise / erosão' | 'sem alteração';
  voxels: number;
}

/**
 * Sinais indiretos de invasão na TAC: densidade da cartilagem junto ao tumor comparada com o ponto
 * simétrico do outro lado. Esclerose (> +150 HU) e lise/erosão (< −150 HU) são sugestivas mas pouco
 * específicas (a ossificação é assimétrica em muitas pessoas).
 */
export function cartilageSigns(vol: Volume, structs: Uint8Array, names: Names, tumorIds: Set<number>, midX: number): CartilageSign[] {
  const out: CartilageSign[] = [];
  if (!tumorIds.size) return out;
  const seed = new Uint8Array(structs.length);
  for (let i = 0; i < structs.length; i++) if (tumorIds.has(structs[i])) seed[i] = 1;
  const d = chamferDistance(seed, vol.dims, vol.spacing, 8);
  const [nx, ny] = vol.dims, sp = vol.spacing, o = vol.origin;
  for (const [id, name] of names) {
    if (!/cartilagem|hioide/i.test(name)) continue;
    const near: number[] = [], mir: number[] = [];
    // a parte da cartilagem mais próxima do tumor (até 5 mm)
    let dMin = Infinity;
    for (let i = 0; i < structs.length; i++) if (structs[i] === id) dMin = Math.min(dMin, d[i]);
    if (dMin > 5) continue;
    const lim = dMin + 1.5;
    for (let i = 0; i < structs.length; i++) {
      if (structs[i] !== id || d[i] > lim) continue;
      near.push(vol.data[i]);
      const p = voxPos(vol, i);
      const mx = 2 * midX - p[0];
      const ii = Math.round((mx - o[0]) / sp[0]);
      if (ii < 0 || ii >= nx) continue;
      const k = Math.floor(i / (nx * ny)), j = Math.floor(i / nx) % ny;
      // procura a cartilagem mais próxima no lado oposto (±2 voxels)
      let best = NaN;
      for (let a = -2; a <= 2 && Number.isNaN(best); a++) {
        const q = ii + a;
        if (q >= 0 && q < nx && structs[q + nx * (j + ny * k)] === id) best = vol.data[q + nx * (j + ny * k)];
      }
      if (!Number.isNaN(best)) mir.push(best);
    }
    if (near.length < 4) continue;
    const nH = meanOf(near), mH = meanOf(mir);
    const diff = nH - mH;
    out.push({
      cartilage: name,
      nearHU: nH,
      mirrorHU: mH,
      sign: !Number.isFinite(diff) ? 'sem alteração' : diff > 150 ? 'esclerose' : diff < -150 ? 'lise / erosão' : 'sem alteração',
      voxels: near.length,
    });
  }
  return out;
}

// ================================================================== 2 · RM registada
export type MriSequence = 'T1' | 'T2';
export interface MriFinding {
  region: string;
  value: string;
  level: 'ok' | 'warn';
  note: string;
}

/**
 * Leitura da RM já registada à TAC (mesma grelha):
 *  T1 — gordura dos espaços pré-epiglótico e paraglóticos (hiperintensa) preservada ou substituída;
 *  T2 — sinal da cartilagem junto ao tumor comparado com o tumor (critérios de Becker: semelhante ao
 *       tumor = invasão provável; claramente mais alto = inflamação/edema peritumoral).
 */
export function mriAssessment(
  mri: Float32Array,
  g: Grid,
  labels: Uint8Array,
  structs: Uint8Array | null,
  names: Names,
  f: LarynxFrame,
  seq: MriSequence,
): MriFinding[] {
  const [nx, ny, nz] = g.dims, sp = g.spacing, o = g.origin;
  const out: MriFinding[] = [];
  const at = (x: number, y: number, z: number) => {
    const i = Math.round((x - o[0]) / sp[0]), j = Math.round((y - o[1]) / sp[1]), k = Math.round((z - o[2]) / sp[2]);
    return i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? -1 : i + nx * (j + ny * k);
  };
  const tumorIds = findIds(names, /tumor|neoplasia|lesão/i);
  if (seq === 'T1') {
    // referências: gordura subcutânea e músculo do pescoço entre o hioide e a cricoide
    const fat: number[] = [], mus: number[] = [];
    const k0 = Math.max(0, Math.round((f.cricoidBottomZ - o[2]) / sp[2])), k1 = Math.min(nz - 1, Math.round((f.hyoidZ - o[2]) / sp[2]));
    for (let k = k0; k <= k1; k += 2)
      for (let i = k * nx * ny; i < (k + 1) * nx * ny; i += 3) {
        if (labels[i] === LABEL_FAT) fat.push(mri[i]);
        else if (labels[i] === LABEL_SOFT && !(structs && tumorIds.has(structs[i]))) mus.push(mri[i]);
      }
    const fatI = median(fat), musI = median(mus);
    if (!Number.isFinite(fatI) || !Number.isFinite(musI) || fatI <= musI * 1.15) {
      out.push({ region: 'Referências', value: '—', level: 'warn', note: 'A gordura não é mais brilhante que o músculo: não parece uma sequência T1 (ou falta a segmentação da gordura).' });
      return out;
    }
    const thr = (fatI + musI) / 2;
    const regions: { name: string; test: (x: number, y: number, z: number) => boolean; z0: number; z1: number }[] = [
      {
        name: 'Espaço pré-epiglótico',
        z0: f.zg + 6,
        z1: f.hyoidZ + 4,
        test: (x, y, z) => {
          const s = sliceAt(f, z);
          return Math.abs(x - f.midX) < 9 && y < s.yAnt - 2 && y > s.yFront + 1;
        },
      },
      ...(['direito', 'esquerdo'] as const).map((side) => ({
        name: `Espaço paraglótico ${side}`,
        z0: f.cricoidTopAntZ + 2,
        z1: f.zg + 14,
        test: (x: number, y: number, z: number) => {
          const s = sliceAt(f, z);
          const dx = (x - f.midX) * (side === 'direito' ? -1 : 1);
          return dx > s.halfW + 1 && dx < s.wOuter - 1.5 && y > s.yAnt && y < s.yPost + 3;
        },
      })),
    ];
    for (const r of regions) {
      let n = 0, hi = 0;
      for (let z = r.z0; z <= r.z1; z += sp[2])
        for (let y = f.slices[0].yFront - 10; y <= f.slices[0].yPost + 10; y += sp[1])
          for (let x = f.midX - 25; x <= f.midX + 25; x += sp[0]) {
            if (!r.test(x, y, z)) continue;
            const id = at(x, y, z);
            if (id < 0 || labels[id] === LABEL_AIR || labels[id] === LABEL_BONE) continue;
            n++;
            if (mri[id] >= thr) hi++;
          }
      if (n < 10) {
        out.push({ region: r.name, value: '—', level: 'warn', note: 'Região demasiado pequena nesta resolução.' });
        continue;
      }
      const pct = (100 * hi) / n;
      out.push({
        region: r.name,
        value: `${f0(pct)} % de gordura`,
        level: pct < 40 ? 'warn' : 'ok',
        note: pct < 40 ? 'Gordura substituída por tecido de sinal intermédio: sugere invasão (ou edema/fibrose pós-RT).' : 'Gordura em grande parte preservada.',
      });
    }
    return out;
  }
  // T2: cartilagem junto ao tumor vs tumor
  if (!structs || !tumorIds.size) {
    out.push({ region: 'Cartilagem', value: '—', level: 'warn', note: 'Marque o tumor para comparar o sinal T2.' });
    return out;
  }
  const seed = new Uint8Array(structs.length);
  const tumorSig: number[] = [];
  for (let i = 0; i < structs.length; i++)
    if (tumorIds.has(structs[i])) {
      seed[i] = 1;
      tumorSig.push(mri[i]);
    }
  const tI = median(tumorSig);
  const d = chamferDistance(seed, g.dims, g.spacing, 8);
  for (const [id, name] of names) {
    if (!/cartilagem/i.test(name)) continue;
    const near: number[] = [];
    let dMin = Infinity;
    for (let i = 0; i < structs.length; i++) if (structs[i] === id) dMin = Math.min(dMin, d[i]);
    if (dMin > 5) continue;
    for (let i = 0; i < structs.length; i++) if (structs[i] === id && d[i] <= dMin + 1.5) near.push(mri[i]);
    if (near.length < 4) continue;
    const r = median(near) / tI;
    out.push({
      region: name,
      value: `sinal ${f0(100 * r)} % do tumor`,
      level: r >= 0.8 && r <= 1.2 ? 'warn' : 'ok',
      note:
        r >= 0.8 && r <= 1.2
          ? 'Sinal T2 semelhante ao tumor: invasão provável (Becker).'
          : r > 1.2
            ? 'Sinal T2 mais alto que o tumor: inflamação/edema peritumoral mais provável que invasão.'
            : 'Sinal T2 baixo (cartilagem normal/ossificada): sem sinais de invasão.',
    });
  }
  if (!out.length) out.push({ region: 'Cartilagem', value: '—', level: 'ok', note: 'Nenhuma cartilagem a menos de 5 mm do tumor.' });
  return out;
}

// ================================================================== 3 · mapa endoscópico
export interface EndoRegion {
  id: string;
  label: string;
  subsite: Subsite;
  side?: 'direito' | 'esquerdo';
  /** subsítio supraglótico fino (TNM) */
  fine?: string;
  cord?: 'direita' | 'esquerda';
}

export const ENDO_REGIONS: EndoRegion[] = [
  { id: 'bot', label: 'Base da língua', subsite: 'orofaringe / base da língua' },
  { id: 'val', label: 'Valécula', subsite: 'orofaringe / base da língua' },
  { id: 'epi-s', label: 'Epiglote supra-hioide', subsite: 'supraglote', fine: 'epiglote supra-hioide' },
  { id: 'epi-i', label: 'Epiglote infra-hioide', subsite: 'supraglote', fine: 'epiglote infra-hioide' },
  { id: 'ae-r', label: 'Prega ariepiglótica dta.', subsite: 'supraglote', side: 'direito', fine: 'prega ariepiglótica' },
  { id: 'ae-l', label: 'Prega ariepiglótica esq.', subsite: 'supraglote', side: 'esquerdo', fine: 'prega ariepiglótica' },
  { id: 'fc-r', label: 'Banda ventricular dta.', subsite: 'supraglote', side: 'direito', fine: 'banda ventricular' },
  { id: 'fc-l', label: 'Banda ventricular esq.', subsite: 'supraglote', side: 'esquerdo', fine: 'banda ventricular' },
  { id: 'ary-r', label: 'Aritenoide dta.', subsite: 'supraglote', side: 'direito', fine: 'aritenoide' },
  { id: 'ary-l', label: 'Aritenoide esq.', subsite: 'supraglote', side: 'esquerdo', fine: 'aritenoide' },
  { id: 'vc-r', label: 'Corda vocal dta.', subsite: 'glote', side: 'direito', cord: 'direita' },
  { id: 'vc-l', label: 'Corda vocal esq.', subsite: 'glote', side: 'esquerdo', cord: 'esquerda' },
  { id: 'ac', label: 'Comissura anterior', subsite: 'glote' },
  { id: 'pc', label: 'Comissura posterior', subsite: 'glote' },
  { id: 'sg-r', label: 'Subglote dta.', subsite: 'subglote', side: 'direito' },
  { id: 'sg-l', label: 'Subglote esq.', subsite: 'subglote', side: 'esquerdo' },
  { id: 'pir-r', label: 'Seio piriforme dto.', subsite: 'seio piriforme direito', side: 'direito' },
  { id: 'pir-l', label: 'Seio piriforme esq.', subsite: 'seio piriforme esquerdo', side: 'esquerdo' },
  { id: 'pw', label: 'Parede posterior', subsite: 'parede posterior da hipofaringe' },
  { id: 'pcr', label: 'Retrocricoide', subsite: 'região retrocricoide' },
];

export type EndoMap = Record<string, boolean>;

/** Extensão neutra quando só há endoscopia (sem tumor marcado na TAC). */
export function endoOnlyExtent(): TumorExtent {
  return {
    voxels: 0, volumeCm3: 0, maxDiameterMm: 0, bySubsite: [], site: 'glote', zMin: 0, zMax: 0, crossesMidline: false, anteriorCommissure: false, posteriorCommissure: false,
    preEpiglotticMm: 0, paraglotticMm: 0, subglotticExtMm: 0, supraglotticExtMm: 0, thyroidCartMm: 99, cricoidMm: 99, hyoidMm: 99, thyroidGlandMm: 99, extralaryngealMm3: 0,
    esophagus: false, prevertebralMm: 99, carotids: [], toCricoidBottomMm: 99, toHyoidMm: 99, side: 'direito',
  };
}

/** Junta o mapa endoscópico à extensão da TAC (a endoscopia vê a mucosa; a TAC, a profundidade). */
export function applyEndoscopy(e: TumorExtent | null, map: EndoMap): TumorExtent | null {
  const on = ENDO_REGIONS.filter((r) => map[r.id]);
  if (!on.length) return e;
  const base = e ? { ...e, bySubsite: e.bySubsite.map((s) => ({ ...s })) } : endoOnlyExtent();
  for (const r of on) if (!base.bySubsite.some((s) => s.subsite === r.subsite)) base.bySubsite.push({ subsite: r.subsite, pct: 0, endo: true });
  base.supraSubsites = [...new Set(on.filter((r) => r.fine).map((r) => r.fine!))];
  base.cords = [...new Set(on.filter((r) => r.cord).map((r) => r.cord!))];
  if (map.ac) base.anteriorCommissure = true;
  if (map.pc) base.posteriorCommissure = true;
  const sides = new Set(on.filter((r) => r.side).map((r) => r.side!));
  if (sides.size === 2 || map.ac) base.crossesMidline = base.crossesMidline || sides.size === 2;
  if (!e) {
    base.side = sides.size === 2 ? 'bilateral' : sides.has('esquerdo') ? 'esquerdo' : 'direito';
    const has = (s: Subsite) => on.some((r) => r.subsite === s);
    const hypo = on.some((r) => /piriforme|posterior|retrocricoide/.test(r.subsite));
    const nLar = on.filter((r) => ['supraglote', 'glote', 'subglote'].includes(r.subsite)).length;
    base.site = hypo && on.filter((r) => /piriforme|posterior|retrocricoide/.test(r.subsite)).length >= nLar ? 'hipofaringe' : has('glote') ? 'glote' : has('supraglote') ? 'supraglote' : has('subglote') ? 'subglote' : 'supraglote';
  }
  return base;
}

// ================================================================== 4 · cirurgia transoral
export interface TransoralPlan {
  approach: string;
  scope: string;
  position: string;
  lines: { label: string; value: string; level: 'ok' | 'warn' }[];
}

export function transoralPlan(
  inp: { vol: Volume; labels: Uint8Array; structs: Uint8Array | null; names: Names },
  f: LarynxFrame,
  e: TumorExtent | null,
  expo: { rating: string; axisAngleDeg: number } | null,
): TransoralPlan {
  const { vol, labels, structs, names } = inp;
  const [nx, ny] = vol.dims, sp = vol.spacing;
  const lines: TransoralPlan['lines'] = [];
  const site = e?.site ?? 'glote';
  const hypo = site === 'hipofaringe';
  const oro = !!e?.bySubsite.some((s) => s.subsite === 'orofaringe / base da língua' && (s.pct >= 3 || s.endo));
  const approach = site === 'glote' ? 'TLM (laser CO₂)' : hypo || oro ? 'TORS ou TLM' : 'TLM ou TORS';
  // margem profunda: até à lâmina da tiroide (paraglótico)
  if (e && e.voxels) {
    const need = site === 'glote' ? 1.5 : 5;
    lines.push({
      label: 'Margem profunda (até à tiroide)',
      value: `${e.thyroidCartMm >= 50 ? '—' : f1(e.thyroidCartMm) + ' mm'} · alvo ≥ ${f1(need)} mm (${site === 'glote' ? 'glote' : 'supraglote/hipofaringe'})`,
      level: e.thyroidCartMm >= need ? 'ok' : 'warn',
    });
    lines.push({ label: 'Margem inferior / subglote', value: `${f0(e.subglotticExtMm)} mm abaixo da glote`, level: e.subglotticExtMm <= 5 ? 'ok' : 'warn' });
  }
  // carótidas: distância ao lúmen faríngeo (medialização/retrofaríngea) e ao tumor
  const car = findIds(names, /car[óo]tida/i);
  if (structs && car.size) {
    const air = new Uint8Array(labels.length);
    const kLo = Math.max(0, Math.round((f.cricoidBottomZ - vol.origin[2]) / sp[2])), kHi = Math.min(vol.dims[2] - 1, Math.round((f.hyoidZ + 25 - vol.origin[2]) / sp[2]));
    for (let k = kLo; k <= kHi; k++) {
      const s = sliceAt(f, vol.origin[2] + k * sp[2]);
      for (let j = 0; j < ny; j++) {
        const y = vol.origin[1] + j * sp[1];
        if (y > s.yPrev) continue;
        for (let i = 0; i < nx; i++) {
          const x = vol.origin[0] + i * sp[0];
          if (Math.abs(x - f.midX) > 30) continue;
          const id = i + nx * (j + ny * k);
          if (labels[id] === LABEL_AIR) air[id] = 1;
        }
      }
    }
    const d = chamferDistance(air, vol.dims, sp, 40);
    const per = new Map<string, number>();
    for (let i = 0; i < structs.length; i++) {
      if (!car.has(structs[i])) continue;
      const k = Math.floor(i / (nx * ny));
      if (k < kLo || k > kHi) continue;
      const nm = names.get(structs[i])!;
      per.set(nm, Math.min(per.get(nm) ?? Infinity, d[i]));
    }
    for (const [nm, mm] of per)
      lines.push({ label: `${nm} → lúmen faríngeo`, value: mm >= 40 ? '> 40 mm' : `${f1(mm)} mm`, level: mm < 10 ? 'warn' : 'ok' });
    if ([...per.values()].some((v) => v < 10)) lines.push({ label: 'Alerta', value: 'Carótida próxima da faringe (medializada/retrofaríngea): dissecção lateral transoral arriscada.', level: 'warn' });
    if (e && e.carotids.length) for (const k of e.carotids) lines.push({ label: `Tumor × ${k.name}`, value: `${f0(k.pct)} % da circunferência`, level: k.pct > 0 ? 'warn' : 'ok' });
  }
  // artéria laríngea superior: entra pela membrana tiro-hioideia, lateral
  const zSla = (f.hyoidZ + f.notchZ) / 2;
  const s = sliceAt(f, zSla);
  if (e && e.voxels && structs) {
    const tIds = findIds(names, /tumor|neoplasia|lesão/i);
    for (const side of ['direito', 'esquerdo'] as const) {
      const p: Vec3 = [f.midX + (side === 'direito' ? -1 : 1) * (s.wOuter + 2), s.cy, zSla];
      let best = Infinity;
      for (let i = 0; i < structs.length; i++) {
        if (!tIds.has(structs[i])) continue;
        const q = voxPos(vol, i);
        best = Math.min(best, Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]));
      }
      lines.push({ label: `Pedículo laríngeo superior ${side} (estimado)`, value: `${f0(best)} mm do tumor`, level: best < 10 ? 'warn' : 'ok' });
    }
  }
  // laringoscópio e posição
  let scope: string;
  if (site === 'glote') scope = e?.anteriorCommissure ? 'Laringoscópio de comissura anterior (tubo estreito e longo, p. ex. tipo Holinger/Steiner)' : 'Laringoscópio de microcirurgia (tipo Kleinsasser) ou de suspensão standard';
  else if (site === 'supraglote') scope = oro ? 'Laringoscópio bivalvado distensível (tipo Weerda) ou TORS com afastador FK/Crowe-Davis' : 'Laringoscópio bivalvado distensível (tipo Weerda)';
  else if (site === 'hipofaringe') scope = 'Hipofaringoscópio/laringoscópio bivalvado de lâmina longa; em TORS, afastador FK com lâmina longa';
  else scope = 'Laringoscópio de suspensão com ótica angulada (subglote)';
  const hard = expo && expo.rating === 'difícil';
  const position = `Posição de "sniffing" (Boyce–Jackson): flexão cervical baixa e extensão atlanto-occipital${hard ? '; contrapressão laríngea externa e laringoscópio de menor calibre (exposição difícil na TAC)' : ''}${expo && expo.axisAngleDeg > 45 ? '; laringe anterior — considerar ótica de 30°/70°' : ''}.`;
  return { approach, scope, position, lines };
}

// ================================================================== 5 · parciais passo a passo
export interface PartialPlan {
  steps: string[];
  planes: { z: number; label: string; color: string }[];
  /** distância a aproximar na pexia (mm) e tensão estimada */
  gapMm: number | null;
  tension: 'baixa' | 'moderada' | 'alta' | null;
  pexy: [Vec3, Vec3] | null;
  pexyName: string;
}

export function partialPlan(f: LarynxFrame, key: ResectionKey): PartialPlan | null {
  const sH = sliceAt(f, f.hyoidZ), sC = sliceAt(f, f.cricoidTopAntZ);
  const hy: Vec3 = [f.midX, sH.yFront - 3, f.hyoidZ];
  const cr: Vec3 = [f.midX, sC.yFront, f.cricoidTopAntZ];
  const tens = (g: number): PartialPlan['tension'] => (g < 30 ? 'baixa' : g <= 45 ? 'moderada' : 'alta');
  if (key === 'chep' || key === 'chp') {
    const gap = f.hyoidZ - f.cricoidTopAntZ;
    const cut = key === 'chep' ? f.zg + 12 : f.hyoidZ - 2;
    return {
      steps: [
        'Incisão em avental; retalho subplatismal até acima do hioide.',
        'Secção dos músculos infra-hioideus (preservando o esterno-hioideu para cobertura) e da faringe no bordo posterior das lâminas da tiroide; desarticulação cricotiroideia preservando os recorrentes.',
        key === 'chep'
          ? `Corte superior através da epiglote acima do pecíolo (z ≈ ${f0(cut)} mm) e da membrana tiro-hioideia.`
          : `Corte superior pelo espaço pré-epiglótico/valécula (epiglote incluída na peça; z ≈ ${f0(cut)} mm).`,
        `Corte inferior no bordo superior da cricoide (z ≈ ${f0(f.cricoidTopAntZ)} mm); preservar pelo menos uma unidade cricoaritenoideia móvel.`,
        key === 'chep' ? 'Cricohioidoepiglotopexia: 3 pontos submucosos cricoide → epiglote → hioide/base da língua.' : 'Cricohioidopexia: 3 pontos cricoide → hioide/base da língua.',
        'Encerramento com traqueotomia temporária; sonda nasogástrica; reabilitação da deglutição.',
      ],
      planes: [
        { z: cut, label: 'corte superior', color: '#f97316' },
        { z: f.cricoidTopAntZ, label: 'corte inferior (cricoide)', color: '#ef4444' },
      ],
      gapMm: gap,
      tension: tens(gap),
      pexy: [cr, hy],
      pexyName: key === 'chep' ? 'Cricohioidoepiglotopexia' : 'Cricohioidopexia',
    };
  }
  if (key === 'supraglotica') {
    const cut = f.zg + 3;
    const sT = sliceAt(f, cut);
    const th: Vec3 = [f.midX, sT.yFront, cut];
    const gap = f.hyoidZ - cut;
    return {
      steps: [
        'Incisão em avental; exposição do hioide e da cartilagem tiroide.',
        'Corte da tiroide a meia altura (acima da comissura anterior, ≈ ponto médio entre a incisura e o bordo inferior).',
        `Corte superior pela valécula/espaço pré-epiglótico (inclui epiglote e hioide se indicado; z ≈ ${f0(f.hyoidZ + 4)} mm).`,
        `Corte endolaríngeo pelo ventrículo, acima das cordas (z ≈ ${f0(cut)} mm), até à aritenoide.`,
        'Tiro-hioidopexia (ou tiro-base da língua) com pontos submucosos.',
        'Traqueotomia temporária; reabilitação da deglutição (risco de aspiração).',
      ],
      planes: [
        { z: f.hyoidZ + 4, label: 'corte superior', color: '#f97316' },
        { z: cut, label: 'corte ventricular', color: '#ef4444' },
      ],
      gapMm: gap,
      tension: tens(gap),
      pexy: [th, hy],
      pexyName: 'Tiro-hioidopexia',
    };
  }
  if (key === 'hemilaringectomia') {
    return {
      steps: [
        'Tirotomia vertical: corte paramediano da tiroide do lado contralateral à lesão (ou na comissura anterior).',
        'Corte posterior vertical à frente/através da aritenoide do lado do tumor.',
        `Cortes horizontais: superior no ventrículo/banda (z ≈ ${f0(f.zg + 6)} mm) e inferior no bordo superior da cricoide (z ≈ ${f0(f.cricoidTopAntZ)} mm).`,
        'Reconstrução da hemilaringe (retalho de músculo pré-tiroideu, banda ventricular ou epiglote).',
      ],
      planes: [
        { z: f.zg + 6, label: 'corte superior', color: '#f97316' },
        { z: f.cricoidTopAntZ, label: 'corte inferior', color: '#ef4444' },
      ],
      gapMm: null,
      tension: null,
      pexy: null,
      pexyName: '',
    };
  }
  return null;
}

// ================================================================== 6 · retalho para o defeito faríngeo
export interface FlapDesign {
  kind: 'primário' | 'remendo' | 'tubular';
  widthMm: number;
  lengthMm: number;
  flap: string;
  notes: string[];
}

/** Circunferência-alvo da neofaringe (≈ 3 cm de diâmetro) */
export const NEOPHARYNX_CIRC_MM = 90;

export function flapDesign(p: PharynxDefect, priorRT: boolean): FlapDesign {
  const notes: string[] = [];
  if (p.circumferential) {
    const w = NEOPHARYNX_CIRC_MM + 10;
    notes.push('Ilha tubulada sobre tubo de bypass salivar (tipo Montgomery) ou sonda; anastomose distal em bisel para evitar estenose.');
    if (p.belowThoracicInlet) notes.push('Defeito abaixo da entrada torácica: considerar transposição gástrica.');
    return { kind: 'tubular', widthMm: w, lengthMm: p.lengthMm + 20, flap: 'ALT tubulado (1.ª escolha) · radial do antebraço tubulado · jejuno livre', notes };
  }
  const missing = Math.max(0, NEOPHARYNX_CIRC_MM - p.remainingMm);
  if (missing <= 10 && !priorRT) {
    notes.push('Mucosa suficiente para encerramento primário; após radioterapia, reforço com peitoral maior em onlay.');
    return { kind: 'primário', widthMm: 0, lengthMm: 0, flap: 'Encerramento primário (± peitoral em onlay)', notes };
  }
  const w = Math.max(30, missing + 10);
  notes.push(`Largura = ${f0(NEOPHARYNX_CIRC_MM)} mm de circunferência-alvo − ${f0(p.remainingMm)} mm de mucosa + 10 mm de sutura.`);
  if (priorRT) notes.push('Leito irradiado: preferir tecido vascularizado (livre ou peitoral) mesmo com mucosa limítrofe.');
  return { kind: 'remendo', widthMm: w, lengthMm: p.lengthMm + 10, flap: w > 60 ? 'ALT em remendo · peitoral maior miocutâneo' : 'Radial do antebraço / ALT fino em remendo · supraclavicular', notes };
}

/** Molde 1:1 da ilha cutânea (SVG em mm, para imprimir a 100 %). */
export function flapTemplateSVG(fd: FlapDesign, title: string): string {
  const W = Math.max(fd.widthMm, 10), L = Math.max(fd.lengthMm, 10);
  const m = 12;
  const tw = W + 2 * m, th = L + 2 * m + 14;
  // fuso: retângulo com pontas (ângulo de ~30°) para o encerramento da zona dadora
  const tip = Math.min(W * 0.9, 25);
  const x0 = m, y0 = m + tip, x1 = m + W, y1 = m + L - tip;
  const path = `M ${x0} ${y0} Q ${m + W / 2} ${m - tip * 0.1} ${x1} ${y0} L ${x1} ${y1} Q ${m + W / 2} ${m + L + tip * 0.1} ${x0} ${y1} Z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${tw}mm" height="${th}mm" viewBox="0 0 ${tw} ${th}">
<rect x="0" y="0" width="${tw}" height="${th}" fill="#fff"/>
<path d="${path}" fill="none" stroke="#000" stroke-width="0.5"/>
<line x1="${m + W / 2}" y1="${m}" x2="${m + W / 2}" y2="${m + L}" stroke="#888" stroke-width="0.3" stroke-dasharray="2 1.5"/>
<text x="${m + W / 2}" y="${m - 3}" font-size="3.2" text-anchor="middle" font-family="sans-serif">cranial</text>
<text x="${m + W / 2}" y="${m + L + 5}" font-size="3.2" text-anchor="middle" font-family="sans-serif">caudal</text>
<text x="${m}" y="${th - 4}" font-size="3" font-family="sans-serif">${title.replace(/[<&]/g, '')} · ${f0(W)} × ${f0(L)} mm · imprimir a 100 %</text>
<line x1="${m}" y1="${th - 10}" x2="${m + 10}" y2="${th - 10}" stroke="#000" stroke-width="0.5"/><text x="${m + 12}" y="${th - 9}" font-size="2.6" font-family="sans-serif">10 mm</text>
</svg>`;
}

/** Vasos recetores mais próximos do centro do defeito (estruturas com nome de vaso). */
export function recipientVessels(structs: Uint8Array, names: Names, g: Grid, center: Vec3): { name: string; mm: number }[] {
  const ids = findIds(names, /car[óo]tida|jugular|tir[oe]oide[ia] superior|facial|cervical transversa|transversa do pescoço/i);
  const best = new Map<number, number>();
  for (let i = 0; i < structs.length; i++) {
    const id = structs[i];
    if (!ids.has(id)) continue;
    const p = voxPos(g, i);
    const d = Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]);
    if (d < (best.get(id) ?? Infinity)) best.set(id, d);
  }
  return [...best].map(([id, mm]) => ({ name: names.get(id)!, mm })).sort((a, b) => a.mm - b.mm);
}

// ================================================================== 7 · dose de radioterapia
export interface DoseRisk {
  pharynxMeanGy: number | null;
  pharynxMaxGy: number | null;
  stomaSkinGy: number | null;
  risk: 'baixo' | 'moderado' | 'alto';
  lines: string[];
}

export function doseRisk(f: LarynxFrame, doseAt: (p: Vec3) => number | null, stomaSkin: Vec3 | null, priorRT: boolean): DoseRisk {
  const vals: number[] = [];
  for (const s of f.slices) {
    if (s.z < f.cricoidBottomZ - 10 || s.z > f.hyoidZ + 10) continue;
    for (const p of [
      [f.midX, s.yPrev - 3, s.z],
      [f.midX - s.wOuter, s.cy, s.z],
      [f.midX + s.wOuter, s.cy, s.z],
    ] as Vec3[]) {
      const d = doseAt(p);
      if (d !== null && Number.isFinite(d)) vals.push(d);
    }
  }
  const lines: string[] = [];
  const mean = vals.length ? meanOf(vals) : null;
  const max = vals.length ? Math.max(...vals) : null;
  const sk = stomaSkin ? doseAt(stomaSkin) : null;
  let risk: DoseRisk['risk'] = priorRT ? 'moderado' : 'baixo';
  if (mean === null) {
    if (priorRT) lines.push('Radioterapia prévia indicada sem RTDOSE importado: risco de fístula estimado como moderado–alto.');
    else lines.push('Sem RTDOSE importado.');
  } else {
    lines.push(`Dose na faringe: média ${f1(mean)} Gy · máx. ${f1(max!)} Gy.`);
    if (mean >= 50 || max! >= 66) risk = 'alto';
    else if (mean >= 30 || priorRT) risk = 'moderado';
  }
  if (sk !== null && sk !== undefined) lines.push(`Dose na pele do traqueostoma: ${f1(sk)} Gy${sk >= 50 ? ' (pele irradiada: maior risco de deiscência/estenose do estoma)' : ''}.`);
  if (risk === 'alto') {
    lines.push('Risco de fístula faringocutânea alto: interpor tecido não irradiado — peitoral maior em onlay ou retalho livre — mesmo com encerramento primário possível.');
    lines.push('Prótese fonatória: punção primária possível com tecido vascularizado; senão, considerar punção secundária.');
  } else if (risk === 'moderado') lines.push('Risco moderado: ponderar reforço com peitoral em onlay.');
  return { pharynxMeanGy: mean, pharynxMaxGy: max, stomaSkinGy: sk ?? null, risk, lines };
}

// ================================================================== 8 · registo de desfechos
export interface LarynxRecord {
  date: string;
  /** do plano */
  tSuggested: string;
  technique: string;
  marginPlannedMm: number | null;
  prosthesisSuggested: number | null;
  reconstruction: string;
  /** desfecho */
  pT: string;
  margins: string;
  fistula: string;
  stomaStenosis: string;
  prosthesisActual: number | null;
  voice: string;
  fois: number | null;
  /** planeado vs real (TAC pós-op): % da cartilagem planeada removida e desvio da prótese (mm) */
  specimenMatchPct?: number | null;
  prosthesisOffsetMm?: number | null;
}

export const RECORD_FIELDS: (keyof LarynxRecord)[] = [
  'date', 'tSuggested', 'technique', 'marginPlannedMm', 'prosthesisSuggested', 'reconstruction', 'pT', 'margins', 'fistula', 'stomaStenosis', 'prosthesisActual', 'voice', 'fois', 'specimenMatchPct', 'prosthesisOffsetMm',
];

export function registryStats(rs: LarynxRecord[]): { n: number; tAgree: number | null; prosthesisDiff: number | null; fistulaPct: number | null; closeMarginPct: number | null; specimenMatch: number | null; prosthesisOffset: number | null } {
  const tRows = rs.filter((r) => r.pT && r.tSuggested);
  const norm = (t: string) => t.trim().toUpperCase().replace(/^P/, '');
  const pRows = rs.filter((r) => r.prosthesisActual && r.prosthesisSuggested);
  const fRows = rs.filter((r) => r.fistula);
  const mRows = rs.filter((r) => r.margins);
  return {
    n: rs.length,
    tAgree: tRows.length ? (100 * tRows.filter((r) => norm(r.pT).startsWith(norm(r.tSuggested).slice(0, 2))).length) / tRows.length : null,
    prosthesisDiff: pRows.length ? meanOf(pRows.map((r) => Math.abs(r.prosthesisActual! - r.prosthesisSuggested!))) : null,
    fistulaPct: fRows.length ? (100 * fRows.filter((r) => r.fistula === 'sim').length) / fRows.length : null,
    closeMarginPct: mRows.length ? (100 * mRows.filter((r) => r.margins !== 'R0 (≥ 5 mm)').length) / mRows.length : null,
    specimenMatch: rs.some((r) => typeof r.specimenMatchPct === 'number') ? meanOf(rs.filter((r) => typeof r.specimenMatchPct === 'number').map((r) => r.specimenMatchPct!)) : null,
    prosthesisOffset: rs.some((r) => typeof r.prosthesisOffsetMm === 'number') ? meanOf(rs.filter((r) => typeof r.prosthesisOffsetMm === 'number').map((r) => r.prosthesisOffsetMm!)) : null,
  };
}

export function registryCSV(rs: LarynxRecord[]): string {
  const q = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [RECORD_FIELDS.join(';'), ...rs.map((r) => RECORD_FIELDS.map((k) => q(r[k])).join(';'))].join('\n');
}

