/**
 * Tiroide e paratiroides: volume por lobo, extensão retroesternal, desvio e compressão da traqueia,
 * trajetos ESTIMADOS dos nervos laríngeos recorrentes, zonas prováveis das paratiroides,
 * compartimento central (nível VI) e via de abordagem (cervical vs esternotomia).
 *
 * Os nervos recorrentes e as paratiroides não se veem na TAC: os trajetos são modelos a partir da
 * traqueia, do esófago e da glândula (sulco traqueoesofágico), para orientar — nunca substituem a
 * identificação/neuromonitorização intraoperatória.
 */
import { LABEL_BONE, LABEL_FAT, LABEL_SOFT } from './labels';
import {
  boundary, centroid, idsMatching, median, minDistance, posOf, round, samplePolyline, sphereVoxels, trackTrachea, voxelsOf,
  type Lumen2D, type RegionInput,
} from './hnCommon';
import type { Vec3 } from './volume';

export interface LobeInfo {
  name: string;
  volumeMl: number;
  /** craniocaudal × transversal × anteroposterior (mm) */
  ccMm: number;
  trMm: number;
  apMm: number;
  zTop: number;
  zBottom: number;
}

export interface TracheaInfo {
  /** desvio máximo do centro da traqueia em relação à linha média (mm; + = para a esquerda do doente) */
  maxDeviationMm: number;
  deviationSide: 'direita' | 'esquerda' | '—';
  deviationZ: number;
  /** área de referência (mediana dos cortes mais largos) e mínima */
  refAreaMm2: number;
  minAreaMm2: number;
  minAreaZ: number;
  /** redução da área no ponto mais estreito (%) */
  narrowingPct: number;
  /** diâmetros no ponto mais estreito */
  minTransverseMm: number;
  minApMm: number;
  /** comprimento traqueal com redução ≥ 25 % (mm) */
  stenosisLengthMm: number;
  pattern: string;
  slices: { z: number; cx: number; area: number }[];
}

export interface Retrosternal {
  /** cota da abertura torácica (fúrcula/manúbrio) usada */
  inletZ: number | null;
  inletSource: string;
  present: boolean;
  volumeBelowMl: number;
  pctBelow: number;
  depthBelowMm: number;
  /** maior largura transversal da glândula abaixo da abertura vs largura da abertura (mm) */
  widthBelowMm: number;
  inletWidthMm: number | null;
  posteriorMediastinum: boolean;
  /** abaixo do arco aórtico (estimado pelo tronco braquiocefálico) */
  belowArch: boolean | null;
  /** a glândula chega ao fim do exame (extensão não avaliável) */
  truncated: boolean;
  grade: string;
}

export interface NerveTrack {
  name: string;
  side: 'dta' | 'esq';
  points: Vec3[];
  /** distância mínima glândula/nódulo → trajeto (mm) */
  glandMm: number | null;
  noduleMm: number | null;
  note: string;
}

export interface ParathyroidZone {
  name: string;
  center: Vec3;
  radiusMm: number;
}

export interface ApproachAdvice {
  approach: 'cervical' | 'cervical (provável) — avaliar com cirurgia torácica' | 'esternotomia/manubriotomia a considerar';
  reasons: string[];
}

export interface ThyroidReport {
  lobes: LobeInfo[];
  totalMl: number;
  nodules: { name: string; volumeMl: number; maxMm: number; lobe: string }[];
  trachea: TracheaInfo | null;
  retro: Retrosternal;
  nerves: NerveTrack[];
  parathyroids: ParathyroidZone[];
  approach: ApproachAdvice;
  centralVoxels: number[];
  centralMl: number;
  centralBounds: { zTop: number; zBottom: number; top: string; bottom: string };
  notes: string[];
}

const GLAND = /tiroide|tiróide|thyroid/i;
const NOT_GLAND = /cartilagem|cartilage|paratir/i;

/** Linha média do pescoço a partir da superfície corporal, se o midX global não for fiável. */
export function thyroidAnalysis(inp: RegionInput): ThyroidReport {
  const { vol, labels, structs, names, midX } = inp;
  const g = vol;
  const [nx, ny, nz] = g.dims, sp = g.spacing, o = g.origin, sl = nx * ny;
  const vx = sp[0] * sp[1] * sp[2];
  const notes: string[] = [];
  const glandIds = idsMatching(names, GLAND, NOT_GLAND);
  const gland = voxelsOf(structs, glandIds);
  if (gland.length < 50) throw new Error('Falta a estrutura «Glândula tiroide» (IA «Ossos e vasos do pescoço» ou pincel).');
  const gPts = gland.map((i) => posOf(g, i));
  const zOf = (i: number) => o[2] + Math.floor(i / sl) * sp[2];
  const gzTop = Math.max(...gPts.map((p) => p[2])), gzBot = Math.min(...gPts.map((p) => p[2]));

  // ---------- referências: cricoide e hioide (estruturas) ----------
  const cric = voxelsOf(structs, idsMatching(names, /cricoide/i));
  const cricBottom = cric.length ? Math.min(...cric.map(zOf)) : gzTop - 5;
  const hyo = voxelsOf(structs, idsMatching(names, /hioide/i));
  const hyoidZ = hyo.length ? hyo.reduce((a, i) => a + zOf(i), 0) / hyo.length : null;

  // ---------- traqueia ----------
  const track = trackTrachea({ vol, labels, midX }, cricBottom);
  const trachea = track.length >= 5 ? tracheaInfo(track, midX, sp[2]) : null;
  if (!trachea) notes.push('Traqueia não seguida na TAC (sem ar no lúmen?): desvio e compressão não medidos.');
  const trAt = (z: number): Lumen2D | null => {
    let best: Lumen2D | null = null;
    for (const l of track) if (!best || Math.abs(l.z - z) < Math.abs(best.z - z)) best = l;
    return best && Math.abs(best.z - z) < 6 ? best : null;
  };

  // ---------- lobos e istmo ----------
  const rightV: number[] = [], leftV: number[] = [], isthV: number[] = [];
  for (const i of gland) {
    const p = posOf(g, i);
    const t = trAt(p[2]);
    const half = t ? (t.xMax - t.xMin) / 2 : 8;
    const cx = t ? t.cx : midX;
    if (Math.abs(p[0] - cx) < half * 0.6 && (!t || p[1] < t.yMin)) isthV.push(i);
    else if (p[0] < cx) rightV.push(i);
    else leftV.push(i);
  }
  const lobe = (name: string, v: number[]): LobeInfo => {
    const ps = v.map((i) => posOf(g, i));
    const ext = (a: number) => (ps.length ? Math.max(...ps.map((p) => p[a])) - Math.min(...ps.map((p) => p[a])) + sp[a] : 0);
    return {
      name, volumeMl: round((v.length * vx) / 1000, 1), trMm: round(ext(0)), apMm: round(ext(1)), ccMm: round(ext(2)),
      zTop: ps.length ? Math.max(...ps.map((p) => p[2])) : NaN, zBottom: ps.length ? Math.min(...ps.map((p) => p[2])) : NaN,
    };
  };
  const lobes = [lobe('Lobo direito', rightV), lobe('Lobo esquerdo', leftV), lobe('Istmo', isthV)];

  // ---------- nódulos (estruturas com "nódulo" no nome) ----------
  const nodules = [...idsMatching(names, /nódulo|nodulo|nodule|bócio mergulhante/i)].map((id) => {
    const v = voxelsOf(structs, new Set([id]));
    const ps = v.map((i) => posOf(g, i));
    const c = centroid(ps);
    let maxMm = 0;
    const b = boundary(g, v);
    for (let a = 0; a < b.length; a += Math.max(1, Math.floor(b.length / 200)))
      for (let q = a + 1; q < b.length; q += Math.max(1, Math.floor(b.length / 200))) {
        const pa = posOf(g, b[a]), pb = posOf(g, b[q]);
        maxMm = Math.max(maxMm, Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]));
      }
    return { name: names.get(id) ?? 'Nódulo', volumeMl: round((v.length * vx) / 1000, 1), maxMm: round(maxMm + sp[0]), lobe: c[0] < midX ? 'direito' : 'esquerdo', pts: ps };
  });

  // ---------- abertura torácica ----------
  let inletZ: number | null = null, inletSource = '';
  const sternum = voxelsOf(structs, idsMatching(names, /esterno|manúbrio|manubrio|clavícula|clavicula|sternum|clavicle/i, /cleido|mastoid/i));
  if (sternum.length) {
    // topo do manúbrio / clavículas na zona mediana
    const mid = sternum.filter((i) => Math.abs(posOf(g, i)[0] - midX) < 30);
    inletZ = Math.max(...(mid.length ? mid : sternum).map(zOf));
    inletSource = 'estrutura do esterno/clavículas';
  } else {
    // osso anterior à traqueia, na linha média, abaixo da cricoide (manúbrio)
    for (let k = Math.min(nz - 1, Math.floor((cricBottom - 15 - o[2]) / sp[2])); k >= 0 && inletZ === null; k--) {
      const z = o[2] + k * sp[2];
      const t = trAt(z);
      const yLim = t ? t.yMin - 4 : Infinity;
      let n = 0;
      for (let j = 0; j < ny; j++) {
        const y = o[1] + j * sp[1];
        if (y > yLim) break;
        for (let i = Math.round((midX - 25 - o[0]) / sp[0]); i <= Math.round((midX + 25 - o[0]) / sp[0]); i++) if (labels[k * sl + i + nx * j] === LABEL_BONE) n++;
      }
      if (n * sp[0] * sp[1] > 60) {
        inletZ = z;
        inletSource = 'manúbrio detetado na TAC';
      }
    }
  }
  const scanBottom = o[2];
  const truncated = gzBot <= scanBottom + 2 * sp[2];
  if (inletZ === null) notes.push('Fúrcula esternal não encontrada no exame (sem manúbrio/clavículas): a extensão retroesternal é avaliada só pelo fim do exame.');

  // arco aórtico ≈ origem do tronco braquiocefálico (extremo inferior, se não for o fim do exame)
  const bct = voxelsOf(structs, idsMatching(names, /braquiocef|brachiocephalic/i));
  const bctBottom = bct.length ? Math.min(...bct.map(zOf)) : null;
  const archZ = bctBottom !== null && bctBottom > scanBottom + 3 * sp[2] ? bctBottom : null;

  // ---------- retroesternal ----------
  const below = inletZ === null ? [] : gland.filter((i) => zOf(i) < inletZ!);
  const widthAt = (vv: number[]) => {
    const byK = new Map<number, { a: number; b: number }>();
    for (const i of vv) {
      const k = Math.floor(i / sl), x = posOf(g, i)[0];
      const e = byK.get(k) ?? { a: Infinity, b: -Infinity };
      e.a = Math.min(e.a, x);
      e.b = Math.max(e.b, x);
      byK.set(k, e);
    }
    let w = 0;
    for (const e of byK.values()) w = Math.max(w, e.b - e.a + sp[0]);
    return w;
  };
  let inletWidth: number | null = null;
  if (inletZ !== null && !sternum.length) inletWidth = null;
  if (inletZ !== null) {
    // largura interna da abertura: distância entre ossos (ou corpo) ao nível da abertura, à frente da coluna
    const k = Math.round((inletZ - o[2]) / sp[2]);
    const t = trAt(inletZ);
    if (t) {
      const j = Math.round((t.cy - o[1]) / sp[1]);
      let a = Math.round((t.cx - o[0]) / sp[0]), b = a;
      while (a > 0 && labels[k * sl + a + nx * j] !== LABEL_BONE && labels[k * sl + a + nx * j] !== 0) a--;
      while (b < nx - 1 && labels[k * sl + b + nx * j] !== LABEL_BONE && labels[k * sl + b + nx * j] !== 0) b++;
      inletWidth = round((b - a) * sp[0]);
    }
  }
  const postMed = below.some((i) => {
    const p = posOf(g, i);
    const t = trAt(p[2]);
    return !!t && p[1] > t.yMax + 2 && Math.abs(p[0] - t.cx) < (t.xMax - t.xMin) / 2 + 6;
  });
  const depthBelow = inletZ !== null && below.length ? inletZ - gzBot : 0;
  const belowArch = archZ === null ? null : gzBot < archZ;
  const present = depthBelow > 0 || (inletZ === null && truncated);
  let grade = 'sem extensão retroesternal';
  if (present) {
    if (truncated) grade = 'extensão abaixo do campo do exame — profundidade não avaliável';
    else if (belowArch) grade = 'grau II–III (abaixo do arco aórtico)';
    else grade = 'grau I (acima do arco aórtico)';
  }
  const retro: Retrosternal = {
    inletZ, inletSource, present, volumeBelowMl: round((below.length * vx) / 1000, 1), pctBelow: round((100 * below.length) / gland.length),
    depthBelowMm: round(depthBelow), widthBelowMm: round(widthAt(below)), inletWidthMm: inletWidth, posteriorMediastinum: postMed, belowArch, truncated, grade,
  };

  // ---------- nervos recorrentes (estimados no sulco traqueoesofágico) ----------
  const nerves: NerveTrack[] = [];
  const nodPts = nodules.flatMap((n) => n.pts);
  if (track.length >= 5) {
    const step = Math.max(1, Math.round(6 / sp[2]));
    for (const side of ['dta', 'esq'] as const) {
      const lat = side === 'dta' ? -1 : 1;
      const pts: Vec3[] = [];
      const zLow = track[0].z;
      for (let q = 0; q < track.length; q += step) {
        const t = track[q];
        const half = (t.xMax - t.xMin) / 2;
        let x = t.cx + lat * (half + 2.5), y = t.yMax + 1;
        // à direita, o nervo sobe obliquamente desde a subclávia: mais lateral e anterior em baixo
        if (side === 'dta') {
          const ref = inletZ ?? zLow;
          const f = Math.max(0, Math.min(1, (ref + 25 - t.z) / 35));
          x += lat * 10 * f;
          y -= 6 * f;
        }
        pts.push([x, y, t.z]);
      }
      // entrada na laringe: atrás da articulação cricotiroideia
      const top = track[track.length - 1];
      pts.push([top.cx + lat * ((top.xMax - top.xMin) / 2 + 4), top.yMax + 2, cricBottom + 4]);
      const dense = samplePolyline(pts, 1.5);
      const sideGland = gPts.filter((p) => (lat < 0 ? p[0] < midX : p[0] >= midX));
      const gd = minDistance(dense, boundary(g, gland).map((i) => posOf(g, i)).filter((p) => (lat < 0 ? p[0] < midX : p[0] >= midX)), 60);
      const nd = nodPts.length ? minDistance(dense, nodPts, 60) : null;
      nerves.push({
        name: `Nervo laríngeo recorrente ${side}. (trajeto estimado)`, side, points: pts, glandMm: gd ? round(gd.d) : sideGland.length ? 60 : null, noduleMm: nd ? round(nd.d) : null,
        note: side === 'dta'
          ? 'Sobe obliquamente desde a subclávia até ao sulco traqueoesofágico; 0,5–1 % são não recorrentes (subclávia aberrante).'
          : 'Contorna o arco aórtico e sobe no sulco traqueoesofágico, mais vertical.',
      });
    }
  } else notes.push('Sem traqueia seguida: trajetos dos nervos recorrentes não estimados.');

  // ---------- paratiroides (zonas prováveis) ----------
  const parathyroids: ParathyroidZone[] = [];
  for (const [sideName, v, lat] of [['dta', rightV, -1], ['esq', leftV, 1]] as const) {
    if (v.length < 20) continue;
    const ps = v.map((i) => posOf(g, i));
    const zt = Math.max(...ps.map((p) => p[2])), zb = Math.min(...ps.map((p) => p[2]));
    const L = zt - zb;
    const post = (z: number) => {
      const band = ps.filter((p) => Math.abs(p[2] - z) < 4);
      if (!band.length) return null;
      const yMax = Math.max(...band.map((p) => p[1]));
      const back = band.filter((p) => p[1] > yMax - 4);
      const c = centroid(back);
      return [c[0] - lat * 2, yMax + 2, z] as Vec3;
    };
    // superior: face posterior do terço superior (junção cricotiroideia); inferior: polo inferior
    const sup = post(Math.min(zt - 0.25 * L, cricBottom - 2));
    if (sup) parathyroids.push({ name: `Paratiroide superior ${sideName}. (zona provável)`, center: sup, radiusMm: 6 });
    const lowBand = ps.filter((p) => p[2] < zb + 8);
    if (lowBand.length) {
      const c = centroid(lowBand);
      parathyroids.push({ name: `Paratiroide inferior ${sideName}. (zona provável)`, center: [c[0], c[1] + 2, zb + 2], radiusMm: 8 });
    }
  }

  // ---------- compartimento central (nível VI) ----------
  const zTopVI = hyoidZ ?? gzTop + 25;
  const zBotVI = inletZ ?? archZ ?? scanBottom;
  const carotid = voxelsOf(structs, idsMatching(names, /carótida|carotid/i, /externa|external/i));
  const carMed = new Map<string, number>(); // k|side → |dx| mínimo
  for (const i of carotid) {
    const p = posOf(g, i);
    const key = `${Math.floor(i / sl)}|${p[0] < midX ? 'd' : 'e'}`;
    carMed.set(key, Math.min(carMed.get(key) ?? Infinity, Math.abs(p[0] - midX)));
  }
  // vértebras: face anterior na linha média (osso posterior à traqueia)
  const central: number[] = [];
  for (let k = 0; k < nz; k++) {
    const z = o[2] + k * sp[2];
    if (z > zTopVI || z < zBotVI) continue;
    const t = trAt(z);
    let yPrev = Infinity;
    const iMid = Math.round((midX - o[0]) / sp[0]);
    for (let j = t ? Math.round((t.cy - o[1]) / sp[1]) : Math.round((0 - o[1]) / sp[1]); j < ny; j++)
      if (labels[k * sl + iMid + nx * j] === LABEL_BONE) {
        yPrev = o[1] + j * sp[1];
        break;
      }
    for (const side of ['d', 'e'] as const) {
      let med = carMed.get(`${k}|${side}`) ?? NaN;
      if (!Number.isFinite(med)) {
        for (let dk = 1; dk < 6 && !Number.isFinite(med); dk++) med = carMed.get(`${k + dk}|${side}`) ?? carMed.get(`${k - dk}|${side}`) ?? NaN;
      }
      if (!Number.isFinite(med)) med = 18;
      for (let j = 0; j < ny; j++) {
        const y = o[1] + j * sp[1];
        if (y > yPrev - 2) break;
        for (let i = 0; i < nx; i++) {
          const x = o[0] + i * sp[0];
          const dx = x - midX;
          if ((side === 'd') !== dx < 0) continue;
          if (Math.abs(dx) >= med - 1) continue;
          const id = k * sl + i + nx * j;
          const l = labels[id];
          if (l !== LABEL_FAT && l !== LABEL_SOFT) continue;
          if (structs && structs[id]) continue;
          central.push(id);
        }
      }
    }
  }
  // tira a pele/subcutâneo: só voxels a ≥ 6 mm da superfície anterior? (aproximação: y ≥ ventral da traqueia − 25 mm)
  const centralF = central.filter((id) => {
    const p = posOf(g, id);
    const t = trAt(p[2]);
    return !t || p[1] > t.yMin - 22;
  });

  // ---------- abordagem ----------
  const reasons: string[] = [];
  let approach: ApproachAdvice['approach'] = 'cervical';
  if (!retro.present) reasons.push('Sem extensão abaixo da fúrcula esternal.');
  else {
    const tooWide = retro.inletWidthMm !== null && retro.widthBelowMm > retro.inletWidthMm;
    const deep = retro.belowArch === true || retro.depthBelowMm > 50;
    if (deep || retro.posteriorMediastinum || tooWide || retro.truncated) {
      approach = deep || tooWide ? 'esternotomia/manubriotomia a considerar' : 'cervical (provável) — avaliar com cirurgia torácica';
      if (retro.belowArch) reasons.push('Glândula abaixo do arco aórtico.');
      if (retro.depthBelowMm > 50) reasons.push(`Desce ${retro.depthBelowMm} mm abaixo da fúrcula.`);
      if (tooWide) reasons.push(`Porção torácica (${retro.widthBelowMm} mm) mais larga do que a abertura torácica (${retro.inletWidthMm} mm) — «efeito iceberg».`);
      if (retro.posteriorMediastinum) reasons.push('Extensão ao mediastino posterior (atrás da traqueia).');
      if (retro.truncated) reasons.push('O exame termina antes do polo inferior: pedir TAC até ao arco aórtico.');
    } else {
      reasons.push(`Retroesternal ${retro.grade}, ${retro.depthBelowMm} mm abaixo da fúrcula, sem mediastino posterior: em geral removível por via cervical.`);
    }
  }
  if (trachea && trachea.narrowingPct >= 50) reasons.push(`Compressão traqueal de ${trachea.narrowingPct} %: preparar via aérea difícil (fibroscopia acordada/videolaringoscópio) e avaliar traqueomalácia no fim.`);

  return {
    lobes, totalMl: round((gland.length * vx) / 1000, 1), nodules: nodules.map(({ pts: _p, ...n }) => n), trachea, retro, nerves, parathyroids,
    approach: { approach, reasons }, centralVoxels: centralF, centralMl: round((centralF.length * vx) / 1000, 1),
    centralBounds: { zTop: round(zTopVI), zBottom: round(zBotVI), top: hyoidZ !== null ? 'osso hioide' : 'estimado (25 mm acima da glândula)', bottom: inletZ !== null ? 'fúrcula esternal' : archZ !== null ? 'tronco braquiocefálico' : 'fim do exame' },
    notes,
  };
}

function tracheaInfo(track: Lumen2D[], midX: number, dz: number): TracheaInfo {
  const areas = track.map((t) => t.areaMm2);
  const sorted = [...areas].sort((a, b) => b - a);
  const ref = median(sorted.slice(0, Math.max(3, Math.ceil(sorted.length * 0.25))));
  let maxDev = 0, devZ = track[0].z, minA = Infinity, minZ = track[0].z, minI = 0;
  track.forEach((t, i) => {
    const d = t.cx - midX;
    if (Math.abs(d) > Math.abs(maxDev)) {
      maxDev = d;
      devZ = t.z;
    }
    if (t.areaMm2 < minA) {
      minA = t.areaMm2;
      minZ = t.z;
      minI = i;
    }
  });
  const m = track[minI];
  const tr = m.xMax - m.xMin, ap = m.yMax - m.yMin;
  const sten = track.filter((t) => t.areaMm2 < 0.75 * ref).length * dz;
  const narrowing = Math.max(0, round(100 * (1 - minA / ref), 0));
  let pattern = 'calibre normal';
  if (narrowing >= 25) pattern = tr < 0.6 * ap ? 'compressão lateral («em bainha de sabre»/bilateral)' : ap < 0.6 * tr ? 'compressão anteroposterior' : 'estreitamento concêntrico';
  return {
    maxDeviationMm: round(maxDev), deviationSide: Math.abs(maxDev) < 3 ? '—' : maxDev < 0 ? 'direita' : 'esquerda', deviationZ: round(devZ),
    refAreaMm2: round(ref, 0), minAreaMm2: round(minA, 0), minAreaZ: round(minZ), narrowingPct: narrowing, minTransverseMm: round(tr), minApMm: round(ap),
    stenosisLengthMm: round(sten), pattern, slices: track.map((t) => ({ z: round(t.z), cx: round(t.cx - midX), area: round(t.areaMm2, 0) })),
  };
}

/** Voxels de um tubo à volta dos trajetos (para mostrar em 3D/estrutura). */
export function zoneVoxels(g: Parameters<typeof sphereVoxels>[0], zones: ParathyroidZone[]): number[] {
  return zones.flatMap((z) => sphereVoxels(g, z.center, z.radiusMm));
}
