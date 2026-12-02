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

  // ---------------- via aérea: seguida corte a corte (atravessa uma glote fechada e exclui pulmões/esófago)
  let zTopLimit = Infinity;
  if (softPalate) zTopLimit = Math.min(...[...softPalate].map((id) => pos(id)[2]));
  else if (L.hyoidZ !== undefined) zTopLimit = L.hyoidZ + 40;
  const larAir = find(structs, names, /via aérea laríngea/i);
  const isAir = (id: number) => labels[id] === LABEL_AIR;
  const maxDx = 35;
  const i0 = Math.max(0, Math.floor((midX - maxDx - o[0]) / sp[0])), i1 = Math.min(nx - 1, Math.ceil((midX + maxDx - o[0]) / sp[0]));
  const bw = i1 - i0 + 1;
  type Blob = { ids: number[]; cx: number; cy: number; set: Set<number> };
  /** componentes 2D de ar perto da linha média num corte */
  const blobs = (k: number): Blob[] => {
    const lab = new Int32Array(bw * ny);
    const out: Blob[] = [];
    const q: number[] = [];
    for (let j = 0; j < ny; j++)
      for (let ii = 0; ii < bw; ii++) {
        const id = i0 + ii + nx * (j + ny * k);
        if (lab[ii + bw * j] || !isAir(id)) continue;
        const b: Blob = { ids: [], cx: 0, cy: 0, set: new Set<number>() };
        lab[ii + bw * j] = out.length + 1;
        q.length = 0;
        q.push(ii + bw * j);
        while (q.length) {
          const c = q.pop()!;
          const ci = c % bw, cj = Math.floor(c / bw);
          b.ids.push(i0 + ci + nx * (cj + ny * k));
          b.set.add(c);
          b.cx += o[0] + (i0 + ci) * sp[0];
          b.cy += o[1] + cj * sp[1];
          for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const a = ci + di, bb = cj + dj;
            if (a < 0 || bb < 0 || a >= bw || bb >= ny) continue;
            if (lab[a + bw * bb] || !isAir(i0 + a + nx * (bb + ny * k))) continue;
            lab[a + bw * bb] = out.length + 1;
            q.push(a + bw * bb);
          }
        }
        b.cx /= b.ids.length;
        b.cy /= b.ids.length;
        out.push(b);
      }
    // exclui ápices pulmonares e bolsas grandes (> 25 cm²)
    return out.filter((b) => b.ids.length * sp[0] * sp[1] < 2500);
  };
  const airway = new Uint8Array(labels.length);
  // semente: centro da via aérea laríngea (IA); senão, ao nível do hioide, o maior blob mediano
  let seedK: number, seedXY: [number, number] | null = null;
  if (larAir) {
    const ps = [...larAir].map(pos);
    const c = ps.reduce((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]] as Vec3, [0, 0, 0] as Vec3).map((v) => v / ps.length);
    seedK = Math.round((c[2] - o[2]) / sp[2]);
    seedXY = [c[0], c[1]];
  } else seedK = Math.round(((L.hyoidZ ?? o[2] + (nz / 2) * sp[2]) - o[2]) / sp[2]);
  seedK = Math.max(0, Math.min(nz - 1, seedK));
  const startBlobs = blobs(seedK);
  if (!startBlobs.length) return { profile: [], zTop: 0, zBottom: 0, landmarks: L, alerts: ['Via aérea não identificada (sem ar interno junto à linha média).'], missing };
  const dist2 = (b: Blob, x: number, y: number) => Math.hypot(b.cx - x, b.cy - y);
  const pick0 = seedXY
    ? startBlobs.reduce((a, b) => (dist2(b, seedXY![0], seedXY![1]) < dist2(a, seedXY![0], seedXY![1]) ? b : a))
    : startBlobs.reduce((a, b) => (b.ids.length > a.ids.length ? b : a));
  const chosen = new Map<number, Blob>();
  chosen.set(seedK, pick0);
  const area = (b: Blob) => b.ids.length * sp[0] * sp[1];
  for (const dir of [-1, 1]) {
    // "good" = último corte com lúmen real (≥ 20 mm²): referência de posição, para não seguir bolhas
    let prev = pick0, good = pick0, gaps = 0;
    for (let k = seedK + dir; k >= 0 && k < nz; k += dir) {
      if (o[2] + k * sp[2] > zTopLimit) break;
      const bs = blobs(k);
      // candidatos: sobrepõem-se ao corte anterior ou estão a < 15 mm do último lúmen real
      const cands = bs.filter((b) => {
        for (const c of b.set) if (prev.set.has(c) || good.set.has(c)) return true;
        return dist2(b, good.cx, good.cy) < 20;
      });
      const best = cands.length ? cands.reduce((a, b) => (area(b) > area(a) ? b : a)) : null;
      if (!best || (area(best) < 20 && area(good) >= 20 && gaps < 12)) {
        // glote fechada / corte sem lúmen: regista o que houver (ou 0) e continua (até 12 cortes)
        if (++gaps > 12) break;
        chosen.set(k, best ?? { ids: [], cx: good.cx, cy: good.cy, set: new Set() });
        if (best) prev = best;
        continue;
      }
      gaps = 0;
      chosen.set(k, best);
      prev = best;
      if (area(best) >= 20) good = best;
    }
  }
  /** y do centro do lúmen em cada cota z (para distinguir o que está à frente da via aérea) */
  const lumenY = (z: number): number | undefined => {
    const k = Math.round((z - o[2]) / sp[2]);
    for (let d = 0; d <= 4; d++)
      for (const kk of [k - d, k + d]) {
        const b = chosen.get(kk);
        if (b && b.ids.length) return b.cy;
      }
    return undefined;
  };
  let profile: AreaSample[] = [];
  for (const k of [...chosen.keys()].sort((a, b) => a - b)) {
    const b = chosen.get(k)!;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const id of b.ids) {
      airway[id] = 1;
      const p = pos(id);
      x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
      y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
    }
    profile.push({ z: o[2] + k * sp[2], areaMm2: b.ids.length * sp[0] * sp[1], transverseMm: b.ids.length ? x1 - x0 + sp[0] : 0, apMm: b.ids.length ? y1 - y0 + sp[1] : 0 });
  }
  let a0 = 0, a1 = profile.length;
  while (a0 < a1 && profile[a0].areaMm2 === 0) a0++;
  while (a1 > a0 && profile[a1 - 1].areaMm2 === 0) a1--;
  profile = profile.slice(a0, a1);
  if (profile.length < 3) return { profile, zTop: 0, zBottom: 0, landmarks: L, alerts: ['Via aérea demasiado curta na região analisada.'], missing };
  // descarta os cortes das extremidades (bordos do volume / topo da orofaringe)
  const inner = profile.slice(1, -1);
  const zBottom = profile[0].z, zTop = profile[profile.length - 1].z;

  const levelOf = (z: number) => {
    if (L.cricoidBottomZ !== undefined && z < L.cricoidBottomZ) return 'traqueia';
    if (L.cricoidBottomZ !== undefined && L.thyroidNotchZ !== undefined && z < L.thyroidNotchZ - 10) return 'laringe (glote/subglote)';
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
    seed.set(airway);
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
  const glottic = L.thyroidNotchZ !== undefined && L.cricoidBottomZ !== undefined && minS.z <= L.thyroidNotchZ && minS.z >= L.cricoidBottomZ && minS.areaMm2 < 40;
  let outsideGlottis: AreaSample | undefined;
  if (glottic) {
    const rest = inner.filter((s) => Math.abs(s.z - minS.z) > 10 && s.areaMm2 > 0);
    if (rest.length) outsideGlottis = rest.reduce((a, s) => (s.areaMm2 < a.areaMm2 ? s : a));
    alerts.push(
      `Ponto mais estreito na glote (${minS.areaMm2.toFixed(0)} mm²): pode corresponder a cordas vocais em adução durante a aquisição — confirmar clinicamente (nasofibrolaringoscopia).` +
        (outsideGlottis && ref ? ` Fora da glote, a área mínima é ${outsideGlottis.areaMm2.toFixed(0)} mm² (${levelOf(outsideGlottis.z)}, ${Math.max(0, (1 - outsideGlottis.areaMm2 / ref) * 100).toFixed(0)} % menor que a traqueia).` : ''),
    );
  } else if (stenosisPct !== undefined && stenosisPct >= 50)
    alerts.push(`Estreitamento de ${stenosisPct.toFixed(0)} % em relação à área traqueal (${levelOf(minS.z)}, z = ${minS.z.toFixed(0)} mm).`);

  // subglote: 10 mm inferiores da cricoide (a lâmina posterior sobe até à glote)
  let subglottic: AirwayReport['subglottic'];
  if (L.cricoidBottomZ !== undefined) {
    const z0 = L.cricoidBottomZ, z1 = z0 + 10;
    const at = inner.filter((s) => s.z >= z0 && s.z <= z1 && s.areaMm2 > 0);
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
    let skin = -1, airJ = -1, isth = 0;
    for (let j = 0; j < ny; j++) {
      const id = i + nx * (j + ny * k);
      if (skin < 0 && labels[id] !== LABEL_NONE && labels[id] !== LABEL_AIR) skin = j;
      if (skin >= 0 && airway[id]) {
        airJ = j;
        break;
      }
      if (skin >= 0 && thyroidGland && structs && names.get(structs[id])?.match(/tiroide$|glândula tiroide/i)) isth++;
    }
    if (skin < 0 || airJ < 0) return null;
    return { skinPt: [midX, o[1] + skin * sp[1], z] as Vec3, depthMm: (airJ - skin) * sp[1], isthmusMm: isth * sp[1] };
  };

  // membrana cricotiroideia: entre o bordo inferior da cartilagem tiroide e o arco ANTERIOR da cricoide,
  // usando só cartilagem à frente do lúmen da via aérea
  let cricothyroid: AirwayReport['cricothyroid'];
  if (thyrCart && cricoid) {
    const front = (pts: Vec3[]) => pts.filter((p) => {
      const ly = lumenY(p[2]);
      return ly !== undefined && p[1] < ly - 3;
    });
    const tc = front(near(thyrCart, 10)), cc = front(near(cricoid, 10));
    if (!cc.length) missing.push('arco anterior da cricoide (não calcificado/não segmentado: membrana cricotiroideia não medida)');
    else if (tc.length) {
      const top = Math.min(...tc.map((p) => p[2]));
      const below = cc.filter((p) => p[2] < top).map((p) => p[2]);
      const bottom = below.length ? Math.max(...below) : -Infinity;
      if (Number.isFinite(bottom) && top - bottom >= 2) {
        const zc = (top + bottom) / 2;
        const r = midRay(zc);
        if (r) cricothyroid = { heightMm: top - bottom, skinDepthMm: r.depthMm, point: r.skinPt };
      } else missing.push('espaço cricotiroideu (cartilagens contíguas na segmentação)');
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
