/**
 * Relatório de via aérea a partir da TAC (para anestesia e planeamento de traqueotomia).
 *
 * Só medidas objetivas da imagem — sem escalas clínicas nem previsão: a TAC é feita em decúbito,
 * em posição neutra e em respiração livre; as medidas não substituem a avaliação clínica
 * (abertura de boca, Mallampati, mobilidade cervical…).
 */
import { LABEL_AIR, LABEL_NONE } from './labels';
import { chamferDistance } from './segmentation';
import type { Vec3, Volume } from './volume';

export interface AreaSample {
  z: number;
  areaMm2: number;
  transverseMm: number;
  apMm: number;
}

export interface AirwayReport {
  profile: AreaSample[];
  /** limites da análise (z, mm) */
  zTop: number;
  zBottom: number;
  minArea?: AreaSample & { level: string; tumorAdjacent: boolean };
  referenceAreaMm2?: number;
  stenosisPct?: number;
  subglottic?: { z: number; transverseMm: number; apMm: number; areaMm2: number };
  cricothyroid?: { heightMm: number; skinDepthMm: number; point: Vec3 };
  tracheostomy?: {
    z: number;
    point: Vec3;
    skinToTracheaMm: number;
    isthmusMm: number;
    anteriorVessels: string[];
    bct?: { topZ: number; distanceBelowSiteMm: number; aboveNotchMm?: number; high: boolean };
  };
  hyomentalMm?: number;
  thyromentalMm?: number;
  tumorToAirwayMm?: { name: string; mm: number }[];
  landmarks: { hyoidZ?: number; thyroidNotchZ?: number; cricoidBottomZ?: number; notchZ?: number; menton?: Vec3; hyoidPt?: Vec3; notchPt?: Vec3 };
  alerts: string[];
  missing: string[];
}

type Names = Map<number, string>;

/** Voxels por estrutura (procura pelo nome em português). */
function find(structs: Uint8Array | null, names: Names, re: RegExp): Int32Array | null {
  if (!structs) return null;
  const ids = new Set([...names].filter(([, n]) => re.test(n)).map(([id]) => id));
  if (!ids.size) return null;
  const out: number[] = [];
  for (let i = 0; i < structs.length; i++) if (ids.has(structs[i])) out.push(i);
  return out.length ? Int32Array.from(out) : null;
}

export function airwayReport(vol: Volume, labels: Uint8Array, structs: Uint8Array | null, names: Names, midX: number): AirwayReport {
  const [nx, ny, nz] = vol.dims;
  const sp = vol.spacing, o = vol.origin, sl = nx * ny;
  const pos = (id: number): Vec3 => {
    const i = id % nx, j = Math.floor(id / nx) % ny, k = Math.floor(id / sl);
    return [o[0] + i * sp[0], o[1] + j * sp[1], o[2] + k * sp[2]];
  };
  const alerts: string[] = [];
  const missing: string[] = [];

  // ---------------- marcos
  const hyoid = find(structs, names, /hioide/i);
  const thyrCart = find(structs, names, /cartilagem tiroide/i);
  const cricoid = find(structs, names, /cricoide/i);
  const mandible = find(structs, names, /^mandíbula$/i);
  const clav = find(structs, names, /clavícula/i);
  const bct = find(structs, names, /tronco braquiocef/i);
  const thyroidGland = find(structs, names, /tiroide$|glândula tiroide/i);
  const softPalate = find(structs, names, /palato/i);
  const near = (v: Int32Array, maxDx: number) => [...v].map(pos).filter((p) => Math.abs(p[0] - midX) <= maxDx);
  const L: AirwayReport['landmarks'] = {};
  if (hyoid) {
    const pts = [...hyoid].map(pos);
    L.hyoidZ = pts.reduce((a, p) => a + p[2], 0) / pts.length;
    const mid = near(hyoid, 8);
    if (mid.length) L.hyoidPt = mid.reduce((a, p) => (p[1] < a[1] ? p : a)); // ponto mais anterior do corpo
  } else missing.push('osso hioide');
  if (thyrCart) {
    const mid = near(thyrCart, 8);
    if (mid.length) {
      L.notchPt = mid.reduce((a, p) => (p[2] > a[2] ? p : a));
      L.thyroidNotchZ = L.notchPt[2];
    }
  } else missing.push('cartilagem tiroide');
  if (cricoid) L.cricoidBottomZ = Math.min(...[...cricoid].map((id) => pos(id)[2]));
  else missing.push('cartilagem cricoide');
  if (mandible) {
    const mid = near(mandible, 8);
    if (mid.length) {
      const cy = mid.reduce((a, p) => a + p[1], 0) / mid.length;
      const ant = mid.filter((p) => p[1] <= cy);
      L.menton = ant.reduce((a, p) => (p[2] < a[2] ? p : a));
    }
  } else missing.push('mandíbula');
  if (clav) {
    const med = [...clav].map(pos).filter((p) => Math.abs(p[0] - midX) < 45);
    if (med.length) L.notchZ = Math.max(...med.map((p) => p[2])); // aproximação da fúrcula esternal
  }

  // ---------------- via aérea principal: componente de ar interno com maior extensão vertical
  const comp = new Int32Array(labels.length);
  const queue = new Int32Array(labels.length);
  let best = 0, bestExt = 0, cid = 0;
  for (let s = 0; s < labels.length; s++) {
    if (labels[s] !== LABEL_AIR || comp[s]) continue;
    cid++;
    let h = 0, t = 0, kmin = nz, kmax = -1;
    queue[t++] = s;
    comp[s] = cid;
    while (h < t) {
      const p = queue[h++];
      const k = Math.floor(p / sl);
      if (k < kmin) kmin = k;
      if (k > kmax) kmax = k;
      for (const q of [p - 1, p + 1, p - nx, p + nx, p - sl, p + sl]) {
        if (q < 0 || q >= labels.length || comp[q] || labels[q] !== LABEL_AIR) continue;
        comp[q] = cid;
        queue[t++] = q;
      }
    }
    if (kmax - kmin > bestExt) {
      bestExt = kmax - kmin;
      best = cid;
    }
  }
  if (!best) return { profile: [], zTop: 0, zBottom: 0, landmarks: L, alerts: ['Via aérea não identificada (sem ar interno).'], missing };

  // limite superior da análise: palato mole, ou hioide + 40 mm (orofaringe)
  let zTopLimit = Infinity;
  if (softPalate) zTopLimit = Math.min(...[...softPalate].map((id) => pos(id)[2]));
  else if (L.hyoidZ !== undefined) zTopLimit = L.hyoidZ + 40;

  const profile: AreaSample[] = [];
  for (let k = 0; k < nz; k++) {
    const z = o[2] + k * sp[2];
    if (z > zTopLimit) continue;
    let n = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (comp[i + nx * (j + ny * k)] !== best) continue;
        n++;
        const x = o[0] + i * sp[0], y = o[1] + j * sp[1];
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    if (n) profile.push({ z, areaMm2: n * sp[0] * sp[1], transverseMm: x1 - x0 + sp[0], apMm: y1 - y0 + sp[1] });
  }
  if (profile.length < 3) return { profile, zTop: 0, zBottom: 0, landmarks: L, alerts: ['Via aérea demasiado curta na região analisada.'], missing };
  // descarta os cortes das extremidades (bordos do volume / topo da orofaringe)
  const inner = profile.slice(1, -1);
  const zBottom = profile[0].z, zTop = profile[profile.length - 1].z;

  const levelOf = (z: number) => {
    if (L.cricoidBottomZ !== undefined && z < L.cricoidBottomZ) return 'traqueia';
    if (L.cricoidBottomZ !== undefined && L.thyroidNotchZ !== undefined && z < L.thyroidNotchZ - 15) return 'laringe (glote/subglote)';
    if (L.hyoidZ !== undefined && z < L.hyoidZ) return 'laringe supraglótica / hipofaringe';
    return 'orofaringe';
  };

  // área de referência: traqueia 10–40 mm abaixo da cricoide (ou percentil 75 do perfil)
  const trach = L.cricoidBottomZ !== undefined ? inner.filter((s) => s.z < L.cricoidBottomZ! - 10 && s.z > L.cricoidBottomZ! - 40) : [];
  const sortedA = (trach.length >= 3 ? trach : inner).map((s) => s.areaMm2).sort((a, b) => a - b);
  const ref = trach.length >= 3 ? sortedA[Math.floor(sortedA.length / 2)] : sortedA[Math.floor(sortedA.length * 0.75)];

  // área mínima (média móvel de 3 cortes)
  let mi = 1;
  for (let i = 1; i < inner.length - 1; i++) {
    const a = (inner[i - 1].areaMm2 + inner[i].areaMm2 + inner[i + 1].areaMm2) / 3;
    const b = (inner[mi - 1].areaMm2 + inner[mi].areaMm2 + inner[mi + 1].areaMm2) / 3;
    if (a < b) mi = i;
  }
  const minS = inner[Math.max(0, Math.min(inner.length - 1, mi))];

  // tumores: distância mínima à via aérea
  const tumors = [...names].filter(([, n]) => /tumor|neoplasia|lesão/i.test(n));
  const tumorToAirwayMm: { name: string; mm: number }[] = [];
  let tumorAdjacent = false;
  if (tumors.length && structs) {
    const seed = new Uint8Array(labels.length);
    for (let i = 0; i < seed.length; i++) if (comp[i] === best) seed[i] = 1;
    const d = chamferDistance(seed, vol.dims, sp, 60);
    for (const [id, name] of tumors) {
      let m = Infinity;
      for (let i = 0; i < structs.length; i++) if (structs[i] === id && d[i] < m) m = d[i];
      if (Number.isFinite(m)) {
        tumorToAirwayMm.push({ name, mm: m });
        if (m < 3) alerts.push(`${name} em contacto com a via aérea (${m.toFixed(1)} mm).`);
      }
    }
    // tumor junto ao ponto de área mínima?
    const k = Math.round((minS.z - o[2]) / sp[2]);
    for (let i = k * sl; i < (k + 1) * sl && !tumorAdjacent; i++)
      if (structs[i] && tumors.some(([id]) => id === structs[i]) && d[i] < 3) tumorAdjacent = true;
  }

  const stenosisPct = ref ? Math.max(0, (1 - minS.areaMm2 / ref) * 100) : undefined;
  if (stenosisPct !== undefined && stenosisPct >= 50)
    alerts.push(`Estreitamento de ${stenosisPct.toFixed(0)} % da via aérea (${levelOf(minS.z)}, z = ${minS.z.toFixed(0)} mm).`);

  // subglote: cortes ao nível da cricoide
  let subglottic: AirwayReport['subglottic'];
  if (cricoid) {
    const cz = [...cricoid].map((id) => pos(id)[2]);
    const z0 = Math.min(...cz), z1 = Math.max(...cz);
    const at = inner.filter((s) => s.z >= z0 && s.z <= z1);
    if (at.length) {
      const m = at.reduce((a, s) => (s.transverseMm < a.transverseMm ? s : a));
      subglottic = { z: m.z, transverseMm: m.transverseMm, apMm: m.apMm, areaMm2: m.areaMm2 };
    }
  }

  // ---------------- ao longo da linha média, de anterior para posterior, a uma cota z
  const midRay = (z: number) => {
    const k = Math.round((z - o[2]) / sp[2]);
    const i = Math.round((midX - o[0]) / sp[0]);
    if (k < 0 || k >= nz || i < 0 || i >= nx) return null;
    let skin = -1, airway = -1, isth = 0;
    for (let j = 0; j < ny; j++) {
      const id = i + nx * (j + ny * k);
      if (skin < 0 && labels[id] !== LABEL_NONE && labels[id] !== LABEL_AIR) skin = j;
      if (skin >= 0 && comp[id] === best) {
        airway = j;
        break;
      }
      if (skin >= 0 && thyroidGland && structs && names.get(structs[id])?.match(/tiroide$|glândula tiroide/i)) isth++;
    }
    if (skin < 0 || airway < 0) return null;
    return { skinPt: [midX, o[1] + skin * sp[1], z] as Vec3, depthMm: (airway - skin) * sp[1], isthmusMm: isth * sp[1] };
  };

  // membrana cricotiroideia
  let cricothyroid: AirwayReport['cricothyroid'];
  if (thyrCart && cricoid) {
    const tc = near(thyrCart, 10), cc = near(cricoid, 10);
    if (tc.length && cc.length) {
      const top = Math.min(...tc.map((p) => p[2]));
      const bottom = Math.max(...cc.filter((p) => p[2] < top).map((p) => p[2]), -Infinity);
      if (Number.isFinite(bottom) && top > bottom) {
        const zc = (top + bottom) / 2;
        const r = midRay(zc);
        if (r) cricothyroid = { heightMm: top - bottom, skinDepthMm: r.depthMm, point: r.skinPt };
      }
    }
  }

  // traqueotomia: 2.º–3.º anéis ≈ 12 mm abaixo do bordo inferior da cricoide
  let tracheostomy: AirwayReport['tracheostomy'];
  if (L.cricoidBottomZ !== undefined) {
    const z = L.cricoidBottomZ - 12;
    const r = midRay(z);
    if (r) {
      // vasos/estruturas críticas à frente da traqueia, ±10 mm
      const vessels = new Set<string>();
      if (structs) {
        const k0 = Math.round((z - 10 - o[2]) / sp[2]), k1 = Math.round((z + 10 - o[2]) / sp[2]);
        const jSkin = Math.round((r.skinPt[1] - o[1]) / sp[1]), jTr = jSkin + Math.round(r.depthMm / sp[1]);
        const i0 = Math.round((midX - 12 - o[0]) / sp[0]), i1 = Math.round((midX + 12 - o[0]) / sp[0]);
        for (let k = Math.max(0, k0); k <= Math.min(nz - 1, k1); k++)
          for (let j = Math.max(0, jSkin); j <= Math.min(ny - 1, jTr); j++)
            for (let i = Math.max(0, i0); i <= Math.min(nx - 1, i1); i++) {
              const n = names.get(structs[i + nx * (j + ny * k)]);
              if (n && /artéria|veia|tronco|carótida|jugular|subclávia/i.test(n)) vessels.add(n);
            }
      }
      let bctInfo: NonNullable<AirwayReport['tracheostomy']>['bct'];
      if (bct) {
        const topZ = Math.max(...[...bct].map((id) => pos(id)[2]));
        const below = z - topZ;
        const above = L.notchZ !== undefined ? topZ - L.notchZ : undefined;
        const high = below < 15 || (above !== undefined && above > 0);
        bctInfo = { topZ, distanceBelowSiteMm: below, aboveNotchMm: above, high };
        if (high)
          alerts.push(
            `Tronco braquiocefálico alto: topo a ${below.toFixed(0)} mm abaixo do local previsto da traqueotomia` +
              (above !== undefined && above > 0 ? ` e ${above.toFixed(0)} mm acima da fúrcula (estimada pelas clavículas)` : '') + '.',
          );
      } else missing.push('tronco braquiocefálico');
      tracheostomy = { z, point: r.skinPt, skinToTracheaMm: r.depthMm, isthmusMm: r.isthmusMm, anteriorVessels: [...vessels], bct: bctInfo };
      if (vessels.size) alerts.push(`Vasos à frente da traqueia no local da traqueotomia: ${[...vessels].join(', ')}.`);
      if (r.depthMm > 30) alerts.push(`Traqueia profunda: ${r.depthMm.toFixed(0)} mm da pele à parede anterior.`);
    }
  }

  const dist = (a?: Vec3, b?: Vec3) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : undefined);

  return {
    profile,
    zTop,
    zBottom,
    minArea: { ...minS, level: levelOf(minS.z), tumorAdjacent },
    referenceAreaMm2: ref,
    stenosisPct,
    subglottic,
    cricothyroid,
    tracheostomy,
    hyomentalMm: dist(L.hyoidPt, L.menton),
    thyromentalMm: dist(L.notchPt, L.menton),
    tumorToAirwayMm,
    landmarks: L,
    alerts,
    missing,
  };
}

/** Características numéricas para o registo de desfechos (base para um futuro modelo preditivo). */
export function airwayFeatures(r: AirwayReport): Record<string, number | null> {
  const f = (x: number | undefined) => (x === undefined || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
  return {
    area_min_mm2: f(r.minArea?.areaMm2),
    area_ref_mm2: f(r.referenceAreaMm2),
    estenose_pct: f(r.stenosisPct),
    tumor_junto_area_min: r.minArea ? (r.minArea.tumorAdjacent ? 1 : 0) : null,
    subglote_transverso_mm: f(r.subglottic?.transverseMm),
    subglote_ap_mm: f(r.subglottic?.apMm),
    cricotiroideia_altura_mm: f(r.cricothyroid?.heightMm),
    cricotiroideia_profundidade_mm: f(r.cricothyroid?.skinDepthMm),
    pele_traqueia_mm: f(r.tracheostomy?.skinToTracheaMm),
    istmo_mm: f(r.tracheostomy?.isthmusMm),
    tbc_abaixo_local_mm: f(r.tracheostomy?.bct?.distanceBelowSiteMm),
    hiomentoniana_mm: f(r.hyomentalMm),
    tiromentoniana_mm: f(r.thyromentalMm),
    tumor_via_aerea_min_mm: r.tumorToAirwayMm?.length ? f(Math.min(...r.tumorToAirwayMm.map((t) => t.mm))) : null,
  };
}
