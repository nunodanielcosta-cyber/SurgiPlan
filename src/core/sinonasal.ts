/**
 * Seios perinasais e base anterior do crânio: subsítios do tumor, invasão da órbita (periórbita,
 * gordura, globo) e da base do crânio/intracraniana, distâncias à carótida interna e ao nervo ótico,
 * e corredores endoscópicos (transetmoidal, transcribriforme, Draf, maxilectomia medial,
 * transpterigoide) com os limites que obrigam a via aberta/combinada.
 *
 * Globos oculares e nervos óticos vêm das estruturas (IA «Glândulas e cavidades») se existirem;
 * senão os globos são detetados (esfera de partes moles rodeada de gordura) e os nervos óticos e a
 * carótida intracraniana são ESTIMADOS — confirmar sempre na RM/TAC.
 */
import { LABEL_AIR, LABEL_BONE } from './labels';
import {
  centroid, idsMatching, minDistance, posOf, round, samplePolyline, tumorGroups, voxelsOf, type RegionInput,
} from './hnCommon';
import type { Vec3 } from './volume';

export type SinoSubsite = 'fossa nasal/septo' | 'seio maxilar' | 'etmoide' | 'seio frontal' | 'esfenoide/clivus' | 'órbita' | 'intracraniano';

export interface Corridor {
  name: string;
  feasible: 'sim' | 'com limites' | 'não';
  why: string;
}

export interface SinonasalReport {
  globes: { side: 'dta' | 'esq'; center: Vec3; source: 'estrutura' | 'detetado' }[];
  subsites: { subsite: SinoSubsite; pct: number }[];
  main: SinoSubsite;
  tumorMl: number;
  orbit: { side: 'dta' | 'esq'; contactMm: number | null; fatPct: number; globeMm: number | null; grade: string }[];
  skullBase: { contactMm: number | null; intracranialPct: number; grade: string };
  opticNerve: { side: 'dta' | 'esq'; source: 'estrutura' | 'estimado'; tumorMm: number | null; points: Vec3[] }[];
  ica: { side: 'dta' | 'esq'; source: 'estrutura' | 'estimada'; tumorMm: number | null; points: Vec3[] }[];
  corridors: Corridor[];
  openApproach: string[];
  orbitVoxels: number[];
  notes: string[];
}

const FAT_MAX = -30, FAT_MIN = -250;

/** Deteta os globos oculares: esfera de partes moles (r ≈ 10–12 mm) rodeada de gordura. */
export function detectGlobes(vol: RegionInput['vol'], midX: number): { side: 'dta' | 'esq'; center: Vec3; score: number }[] {
  const [nx, ny, nz] = vol.dims, sp = vol.spacing, o = vol.origin, d = vol.data;
  const at = (x: number, y: number, z: number) => {
    const i = Math.round((x - o[0]) / sp[0]), j = Math.round((y - o[1]) / sp[1]), k = Math.round((z - o[2]) / sp[2]);
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return NaN;
    return d[i + nx * (j + ny * k)];
  };
  const dirs: Vec3[] = [];
  for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) for (const c of [-1, 0, 1]) if (a || b || c) {
    const n = Math.hypot(a, b, c);
    dirs.push([a / n, b / n, c / n]);
  }
  const best: Record<'dta' | 'esq', { center: Vec3; score: number } | null> = { dta: null, esq: null };
  const step = 3;
  const yMid = o[1] + (ny * sp[1]) / 2, zMid = o[2] + (nz * sp[2]) / 2;
  for (let z = zMid - 60; z < o[2] + nz * sp[2] - 15; z += step)
    for (let y = o[1] + 10; y < yMid; y += step)
      for (let x = o[0] + 15; x < o[0] + nx * sp[0] - 15; x += step) {
        const dx = Math.abs(x - midX);
        if (dx < 15 || dx > 60) continue;
        const c0 = at(x, y, z);
        if (!(c0 > -20 && c0 < 70)) continue;
        let inner = 0, shell = 0;
        for (const v of dirs) {
          const a = at(x + v[0] * 7, y + v[1] * 7, z + v[2] * 7);
          if (a > -20 && a < 70) inner++;
          const b = at(x + v[0] * 16, y + v[1] * 16, z + v[2] * 16);
          if (b > FAT_MIN && b < FAT_MAX) shell++;
        }
        const score = inner / dirs.length + shell / dirs.length;
        if (inner / dirs.length < 0.85 || shell / dirs.length < 0.5) continue;
        const s = x < midX ? 'dta' : 'esq';
        if (!best[s] || score > best[s]!.score) best[s] = { center: [x, y, z], score };
      }
  return (['dta', 'esq'] as const).filter((s) => best[s]).map((s) => ({ side: s, center: best[s]!.center, score: best[s]!.score }));
}

export function sinonasalAnalysis(inp: RegionInput): SinonasalReport {
  const { vol, labels, structs, names, midX } = inp;
  const g = vol;
  const [nx, ny, nz] = g.dims, sp = g.spacing, o = g.origin, sl = nx * ny;
  const vx = sp[0] * sp[1] * sp[2];
  const notes: string[] = [];

  // ---------- globos ----------
  const globes: SinonasalReport['globes'] = [];
  for (const [id, n] of names) {
    if (!/globo ocular|olho|eye(?!_lens)/i.test(n) || /cristalino|lens/i.test(n)) continue;
    const v = voxelsOf(structs, new Set([id]));
    if (v.length < 30) continue;
    const c = centroid(v.map((i) => posOf(g, i)));
    globes.push({ side: c[0] < midX ? 'dta' : 'esq', center: c, source: 'estrutura' });
  }
  if (globes.length < 2) {
    for (const d of detectGlobes(vol, midX)) if (!globes.some((x) => x.side === d.side)) globes.push({ side: d.side, center: d.center, source: 'detetado' });
  }
  if (!globes.length) throw new Error('Globos oculares não encontrados (o exame inclui as órbitas?). Segmente-os com a IA «Glândulas e cavidades».');

  // ---------- tumor (acima da cavidade oral) ----------
  const floorZ = Math.min(...globes.map((x) => x.center[2])) - 45;
  const gYmax = Math.max(...globes.map((x) => x.center[1]));
  const tumorV = tumorGroups(g, structs, names)
    .filter((t) => t.c[2] > floorZ && t.c[1] < gYmax + 45 && Math.abs(t.c[0] - midX) < 50)
    .flatMap((t) => t.vox);
  if (tumorV.length < 5) throw new Error('Não há estrutura «Tumor» na região nasossinusal.');
  const tp = tumorV.map((i) => posOf(g, i));

  // ---------- órbitas: globo + gordura ligada atrás do equador ----------
  const orbitMask = new Uint8Array(labels.length);
  const orbitBySide: Record<'dta' | 'esq', number[]> = { dta: [], esq: [] };
  for (const gl of globes) {
    const c = gl.center;
    const ci = Math.round((c[0] - o[0]) / sp[0]), cj = Math.round((c[1] - o[1]) / sp[1]), ck = Math.round((c[2] - o[2]) / sp[2]);
    const start = ci + nx * (cj + ny * ck);
    const q = [start];
    const seen = new Set<number>([start]);
    while (q.length) {
      const p = q.pop()!;
      const pp = posOf(g, p);
      orbitMask[p] = 1;
      orbitBySide[gl.side].push(p);
      for (const off of [1, -1, nx, -nx, sl, -sl]) {
        const n2 = p + off;
        if (n2 < 0 || n2 >= labels.length || seen.has(n2)) continue;
        const pn = posOf(g, n2);
        const r = Math.hypot(pn[0] - c[0], pn[1] - c[1], pn[2] - c[2]);
        if (r > 40 || pn[1] < c[1] - 4 + (r < 13 ? -20 : 0)) continue;
        // cone orbitário: não passa para fora do bordo lateral do globo nem muito acima/abaixo
        const latS = gl.side === 'dta' ? -1 : 1;
        if (r >= 13 && (latS * (pn[0] - c[0]) > 8 || Math.abs(pn[2] - c[2]) > 16 || pn[1] > c[1] + 38)) continue;
        const hu = vol.data[n2];
        const inGlobe = r < 13 && hu > -20 && hu < 80;
        const fat = hu > FAT_MIN && hu < FAT_MAX && labels[n2] !== LABEL_AIR;
        if (!inGlobe && !fat) continue;
        seen.add(n2);
        q.push(n2);
      }
      void pp;
    }
  }
  const orbitVoxels = [...orbitBySide.dta, ...orbitBySide.esq];

  // ---------- nervos óticos ----------
  const opticNerve: SinonasalReport['opticNerve'] = [];
  const onStruct = voxelsOf(structs, idsMatching(names, /nervo ótico|nervo optico|optic/i)).map((i) => posOf(g, i));
  const apexOf: Record<string, Vec3> = {};
  for (const gl of globes) {
    const lat = gl.side === 'dta' ? -1 : 1;
    const ov = orbitBySide[gl.side].map((i) => posOf(g, i));
    const yMax = ov.length ? Math.max(...ov.map((p) => p[1])) : gl.center[1] + 30;
    const back = ov.filter((p) => p[1] > yMax - 4);
    const apex: Vec3 = back.length ? centroid(back) : [gl.center[0] - lat * 10, gl.center[1] + 30, gl.center[2]];
    apexOf[gl.side] = apex;
    const mine = onStruct.filter((p) => (gl.side === 'dta' ? p[0] < midX : p[0] >= midX));
    if (mine.length) opticNerve.push({ side: gl.side, source: 'estrutura', tumorMm: null, points: mine });
    else {
      const pole: Vec3 = [gl.center[0] - lat * 2, gl.center[1] + 12, gl.center[2]];
      const canal: Vec3 = [apex[0] - lat * 3, apex[1] + 6, apex[2] + 1];
      const chiasm: Vec3 = [midX, canal[1] + 12, canal[2] + 2];
      opticNerve.push({ side: gl.side, source: 'estimado', tumorMm: null, points: [pole, apex, canal, chiasm] });
    }
  }
  for (const n of opticNerve) {
    const pts = n.source === 'estrutura' ? n.points : samplePolyline(n.points, 1.5);
    const d = minDistance(tp, pts, 80);
    n.tumorMm = d ? round(d.d) : null;
    if (n.source === 'estrutura') n.points = [];
  }

  // ---------- carótida interna (segmentos petroso/cavernoso/paraclival) ----------
  const ica: SinonasalReport['ica'] = [];
  const icaStruct = voxelsOf(structs, idsMatching(names, /carótida interna|internal carotid/i)).map((i) => posOf(g, i)).filter((p) => p[2] > floorZ);
  for (const s of ['dta', 'esq'] as const) {
    const lat = s === 'dta' ? -1 : 1;
    const mine = icaStruct.filter((p) => (s === 'dta' ? p[0] < midX : p[0] >= midX));
    const apex = apexOf[s] ?? apexOf[s === 'dta' ? 'esq' : 'dta'];
    if (mine.length) {
      const d = minDistance(tp, mine, 80);
      ica.push({ side: s, source: 'estrutura', tumorMm: d ? round(d.d) : null, points: [] });
    } else if (apex) {
      const ax = midX + lat * Math.max(14, Math.abs(apex[0] - midX) - 2);
      const pts: Vec3[] = [[ax + lat * 4, apex[1] + 22, apex[2] - 22], [ax, apex[1] + 14, apex[2] - 10], [ax - lat * 2, apex[1] + 8, apex[2] - 2], [ax - lat * 3, apex[1] + 8, apex[2] + 6]];
      const d = minDistance(tp, samplePolyline(pts, 1.5), 80);
      ica.push({ side: s, source: 'estimada', tumorMm: d ? round(d.d) : null, points: pts });
    }
  }
  if (!icaStruct.length) notes.push('Carótida interna intracraniana ESTIMADA (lateral ao esfenoide, atrás do ápex orbitário): confirmar na angio-TAC/RM.');

  // ---------- base do crânio (teto ósseo acima da fossa nasal/etmoide) ----------
  const cTop = new Map<string, number>(); // coluna (i,j) → z do topo do osso da base
  const iMid = Math.round((midX - o[0]) / sp[0]);
  const gy = globes.map((x) => x.center[1]);
  const yFront = Math.min(...gy) - 10, yBack = Math.max(...Object.values(apexOf).map((a) => a[1])) + 15;
  const zStart = Math.round((Math.min(...globes.map((x) => x.center[2])) - 25 - o[2]) / sp[2]);
  const halfW = Math.max(10, Math.min(...globes.map((x) => Math.abs(x.center[0] - midX))) - 12);
  const roof: Vec3[] = [];
  for (let j = Math.max(0, Math.round((yFront - o[1]) / sp[1])); j < Math.min(ny, Math.round((yBack - o[1]) / sp[1])); j++)
    for (let i = Math.max(0, iMid - Math.round(halfW / sp[0])); i <= Math.min(nx - 1, iMid + Math.round(halfW / sp[0])); i++) {
      // sobe até encontrar ar/tecido da cavidade e depois o primeiro osso contínuo
      let k = Math.max(0, zStart), seenCav = false;
      for (; k < nz; k++) {
        const l = labels[k * sl + i + nx * j];
        if (l === LABEL_AIR || (seenCav && l !== LABEL_BONE)) seenCav = true;
        if (seenCav && l === LABEL_BONE) break;
      }
      if (k >= nz) continue;
      while (k < nz && labels[k * sl + i + nx * j] === LABEL_BONE) k++;
      const z = o[2] + (k - 1) * sp[2];
      if (z > Math.max(...globes.map((x) => x.center[2])) + 30) continue;
      cTop.set(`${i},${j}`, z);
      roof.push([o[0] + i * sp[0], o[1] + j * sp[1], z]);
    }
  let intracranial = 0;
  for (const p of tp) {
    const i = Math.round((p[0] - o[0]) / sp[0]), j = Math.round((p[1] - o[1]) / sp[1]);
    const z = cTop.get(`${i},${j}`);
    if (z !== undefined && p[2] > z + sp[2]) intracranial++;
  }
  const sbD = roof.length ? minDistance(tp, roof, 80) : null;
  const icPct = round((100 * intracranial) / tp.length, 0);
  const skullBase = {
    contactMm: sbD ? round(sbD.d) : null, intracranialPct: icPct,
    grade: icPct >= 3 ? 'extensão intracraniana (dura ± parênquima — confirmar na RM)' : sbD && sbD.d <= 2 ? 'contacto com a base do crânio (lâmina crivosa/fóvea etmoidal)' : 'sem contacto com a base do crânio',
  };
  if (!roof.length) notes.push('Teto ósseo da base anterior não identificado.');

  // ---------- subsítios ----------
  const count = new Map<SinoSubsite, number>();
  const gz = Math.max(...globes.map((x) => x.center[2]));
  const gLat = Math.min(...globes.map((x) => Math.abs(x.center[0] - midX)));
  const apexY = Math.min(...Object.values(apexOf).map((a) => a[1]));
  for (let q = 0; q < tp.length; q++) {
    const p = tp[q], id = tumorV[q];
    const dx = Math.abs(p[0] - midX);
    const i = Math.round((p[0] - o[0]) / sp[0]), j = Math.round((p[1] - o[1]) / sp[1]);
    const zr = cTop.get(`${i},${j}`);
    let s: SinoSubsite;
    if (orbitMask[id]) s = 'órbita';
    else if (zr !== undefined && p[2] > zr + sp[2]) s = 'intracraniano';
    else if (p[1] > apexY - 4) s = 'esfenoide/clivus';
    else if (p[2] > gz + 12) s = 'seio frontal';
    else if (dx < 9) s = 'fossa nasal/septo';
    else if (p[2] < gz - 14) s = 'seio maxilar';
    else if (dx < gLat - 8) s = 'etmoide';
    else s = 'seio maxilar';
    count.set(s, (count.get(s) ?? 0) + 1);
  }
  const subsites = [...count].map(([subsite, n]) => ({ subsite, pct: round((100 * n) / tp.length, 0) })).sort((a, b) => b.pct - a.pct);
  const main = subsites[0].subsite;
  const has = (s: SinoSubsite, min = 3) => subsites.some((x) => x.subsite === s && x.pct >= min);

  // ---------- órbita ----------
  const orbit: SinonasalReport['orbit'] = [];
  for (const gl of globes) {
    const ov = orbitBySide[gl.side];
    if (!ov.length) continue;
    const ovP = ov.map((i) => posOf(g, i));
    const d = minDistance(tp, ovP, 80);
    const inside = tumorV.filter((i) => orbitMask[i] && (gl.side === 'dta' ? posOf(g, i)[0] < midX : posOf(g, i)[0] >= midX)).length;
    const fatPct = round((100 * inside) / tp.length, 0);
    const globeD = minDistance(tp, ovP.filter((p) => Math.hypot(p[0] - gl.center[0], p[1] - gl.center[1], p[2] - gl.center[2]) < 12), 80);
    const contactMm = d ? round(d.d) : null;
    let grade = 'sem relação com a órbita';
    if (globeD && globeD.d <= 1.5) grade = 'invasão do globo/ápex — exenteração a discutir';
    else if (fatPct >= 3) grade = 'invasão da gordura orbitária (periórbita atravessada)';
    else if (contactMm !== null && contactMm <= 2) grade = 'contacto com a lâmina papirácea/periórbita (ressecável com preservação da órbita)';
    else if (contactMm !== null && contactMm <= 5) grade = 'próximo da órbita (< 5 mm)';
    orbit.push({ side: gl.side, contactMm, fatPct, globeMm: globeD ? round(globeD.d) : null, grade });
  }

  // ---------- corredores endoscópicos ----------
  const corridors: Corridor[] = [];
  const openApproach: string[] = [];
  const latFrontal = tp.some((p) => p[2] > gz + 12 && Math.abs(p[0] - midX) > gLat);
  const antMaxWall = tp.some((p) => p[2] < gz - 14 && p[1] < Math.min(...gy) - 4 && Math.abs(p[0] - midX) > 9);
  const latMax = tp.some((p) => p[2] < gz - 14 && Math.abs(p[0] - midX) > gLat + 6);
  const optMin = Math.min(...opticNerve.map((n) => n.tumorMm ?? Infinity));
  const icaMin = Math.min(...ica.map((n) => n.tumorMm ?? Infinity));
  if (has('fossa nasal/septo') || has('etmoide'))
    corridors.push({ name: 'Transnasal transetmoidal', feasible: 'sim', why: 'Fossa nasal/etmoide: ressecção endoscópica com margens por segmentos (centrípeta, «center-out»).' });
  if (skullBase.contactMm !== null && skullBase.contactMm <= 2)
    corridors.push({ name: 'Transcribriforme (ressecção da base anterior e dura)', feasible: has('intracraniano', 15) ? 'com limites' : 'sim', why: 'Contacto/erosão da lâmina crivosa: incluir a base óssea e a dura na peça; reconstrução multicamada com retalho nasosseptal (avaliar se o septo está livre).' });
  if (has('seio frontal'))
    corridors.push({ name: 'Draf IIb/III (frontal)', feasible: latFrontal ? 'com limites' : 'sim', why: latFrontal ? 'Tumor frontal lateral à linha médio-pupilar: limite do acesso endoscópico — considerar osteoplástico/combinado.' : 'Seio frontal medial à linha médio-pupilar.' });
  if (has('seio maxilar'))
    corridors.push({ name: 'Maxilectomia medial endoscópica / pré-lacrimal', feasible: antMaxWall || latMax ? 'com limites' : 'sim', why: antMaxWall || latMax ? 'Parede anterior/lateral do maxilar atingida: endoscópico com Denker ou maxilectomia aberta.' : 'Paredes medial/posterior do maxilar.' });
  if (has('esfenoide/clivus'))
    corridors.push({ name: 'Transesfenoidal / transpterigoide', feasible: icaMin < 3 ? 'com limites' : 'sim', why: icaMin < 3 ? `Tumor a ${round(icaMin)} mm da carótida interna: controlo vascular, doppler intraoperatório, plano de contingência.` : 'Esfenoide/clivus acessíveis pela via endonasal alargada.' });
  if (orbit.some((x) => x.fatPct >= 3 || (x.globeMm !== null && x.globeMm <= 1.5)))
    corridors.push({ name: 'Órbita', feasible: 'com limites', why: 'Invasão da gordura/globo: ressecção da periórbita ± exenteração (decisão multidisciplinar); a via endoscópica isolada não basta.' });
  if (latFrontal) openApproach.push('Frontal lateral (além da linha médio-pupilar): retalho osteoplástico ou via combinada.');
  if (antMaxWall || latMax) openApproach.push('Parede anterior/lateral do maxilar: maxilectomia aberta (Weber-Ferguson) ou endoscópica + Denker.');
  if (has('intracraniano', 15)) openApproach.push('Extensão intracraniana significativa: ressecção craniofacial ou endoscópica com neurocirurgia; RM para avaliar parênquima.');
  if (orbit.some((x) => x.globeMm !== null && x.globeMm <= 1.5)) openApproach.push('Globo/ápex orbitário atingidos: exenteração da órbita a discutir.');
  if (tp.some((p) => p[1] < Math.min(...gy) - 25)) openApproach.push('Pele/partes moles da face: ressecção externa e reconstrução.');
  if (optMin < 3) notes.push(`Tumor a ${round(optMin)} mm do nervo ótico ${opticNerve.some((n) => n.source === 'estimado') ? '(trajeto estimado)' : ''}: risco visual — descompressão/limite de ressecção.`);
  return {
    globes: globes.map((x) => ({ ...x, center: x.center.map((v) => round(v)) as Vec3 })), subsites, main, tumorMl: round((tp.length * vx) / 1000, 1),
    orbit, skullBase, opticNerve, ica, corridors, openApproach, orbitVoxels, notes,
  };
}
