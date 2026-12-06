/**
 * Fíbula a partir da TAC (ou angio-TC) da perna: perónio real corte a corte (centro, diâmetro, área),
 * zona utilizável (poupa ~6 cm proximais — nervo peroneal — e ~7 cm distais — estabilidade do tornozelo),
 * e perfurantes septocutâneas candidatas quando há contraste (vasos realçados entre o perónio e a pele,
 * no septo crural posterior). Heurístico: confirmar sempre com Doppler/angio-TC lida por radiologista.
 */
import type { Vec3, Volume } from './volume';

export type LegSide = 'dta.' | 'esq.';

export interface FibulaSlice {
  z: number;
  center: Vec3;
  /** diâmetro médio (mm): média da largura e altura da secção */
  diamMm: number;
  areaMm2: number;
}

export interface Perforator {
  /** distância à cabeça do perónio (mm, ao longo do osso) */
  fromHeadMm: number;
  center: Vec3;
  /** distância do vaso à pele (mm) */
  toSkinMm: number;
  slices: number;
}

export interface LegFibulaResult {
  side: LegSide;
  slices: FibulaSlice[];
  /** comprimento do perónio visto na TAC (mm) */
  lengthMm: number;
  /** o exame corta a fíbula (cabeça e/ou maléolo fora do campo) */
  truncated: { head: boolean; ankle: boolean };
  /** zona utilizável, em mm a partir da cabeça */
  usable: { fromMm: number; toMm: number; lengthMm: number };
  diam: { min: number; mean: number; max: number };
  contrast: boolean;
  perforators: Perforator[];
  /** pontos do eixo (da cabeça para o tornozelo) */
  axis: Vec3[];
  notes: string[];
}

interface Comp {
  n: number;
  cx: number;
  cy: number;
  i0: number;
  i1: number;
  j0: number;
  j1: number;
  filled: number;
}

/** Componentes 2D (4-conexos) de uma máscara num corte; área preenchida (com a medular). */
function components2D(mask: Uint8Array, nx: number, ny: number): Comp[] {
  const lab = new Int32Array(nx * ny).fill(-1);
  const out: Comp[] = [];
  const stack: number[] = [];
  for (let s = 0; s < nx * ny; s++) {
    if (!mask[s] || lab[s] >= 0) continue;
    const c: Comp = { n: 0, cx: 0, cy: 0, i0: nx, i1: 0, j0: ny, j1: 0, filled: 0 };
    const id = out.length;
    lab[s] = id;
    stack.push(s);
    while (stack.length) {
      const q = stack.pop()!;
      const i = q % nx, j = (q - i) / nx;
      c.n++;
      c.cx += i;
      c.cy += j;
      if (i < c.i0) c.i0 = i;
      if (i > c.i1) c.i1 = i;
      if (j < c.j0) c.j0 = j;
      if (j > c.j1) c.j1 = j;
      for (const r of [q - 1, q + 1, q - nx, q + nx]) {
        if (r < 0 || r >= nx * ny) continue;
        if ((r === q - 1 && i === 0) || (r === q + 1 && i === nx - 1)) continue;
        if (mask[r] && lab[r] < 0) {
          lab[r] = id;
          stack.push(r);
        }
      }
    }
    c.cx /= c.n;
    c.cy /= c.n;
    out.push(c);
  }
  // área preenchida: tudo o que, na caixa (+1), não é alcançável a partir do bordo sem atravessar o componente
  out.forEach((c, id) => {
    const w = c.i1 - c.i0 + 3, h = c.j1 - c.j0 + 3;
    const seen = new Uint8Array(w * h);
    const st = [0];
    seen[0] = 1;
    let outside = 0;
    while (st.length) {
      const q = st.pop()!;
      outside++;
      const a = q % w, b = (q - a) / w;
      for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const a2 = a + da, b2 = b + db;
        if (a2 < 0 || b2 < 0 || a2 >= w || b2 >= h) continue;
        const r = b2 * w + a2;
        if (seen[r]) continue;
        const gi = c.i0 - 1 + a2, gj = c.j0 - 1 + b2;
        if (gi >= 0 && gj >= 0 && gi < nx && gj < ny && lab[gj * nx + gi] === id) continue;
        seen[r] = 1;
        st.push(r);
      }
    }
    c.filled = w * h - outside;
  });
  return out;
}

export function analyzeLegCT(vol: Volume, o: { side?: LegSide; boneHU?: number; vesselHU?: number } = {}): LegFibulaResult {
  const [nx, ny, nz] = vol.dims;
  const [sx, sy, sz] = vol.spacing;
  const org = vol.origin;
  const boneHU = o.boneHU ?? 250, vesselHU = o.vesselHU ?? 170;
  const px = sx * sy;
  const sl = nx * ny;
  const per: Record<LegSide, { k: number; fib: Comp; tib: Comp }[]> = { 'dta.': [], 'esq.': [] };
  const mask = new Uint8Array(sl);
  const midX = org[0] + ((nx - 1) * sx) / 2;
  for (let k = 0; k < nz; k++) {
    for (let s = 0; s < sl; s++) mask[s] = vol.data[k * sl + s] >= boneHU ? 1 : 0;
    const comps = components2D(mask, nx, ny).filter((c) => c.filled * px >= 20);
    const tibias = comps.filter((c) => c.filled * px >= 180).sort((a, b) => b.filled - a.filled).slice(0, 2);
    for (const t of tibias) {
      const tx = org[0] + t.cx * sx, ty = org[1] + t.cy * sy;
      let best: Comp | null = null, bd = Infinity;
      for (const c of comps) {
        if (c === t || c.filled >= 0.7 * t.filled) continue;
        const d = Math.hypot(org[0] + c.cx * sx - tx, org[1] + c.cy * sy - ty);
        if (d < 12 || d > 60) continue;
        if (d < bd) {
          bd = d;
          best = c;
        }
      }
      if (!best) continue;
      const side: LegSide = tx < midX ? 'dta.' : 'esq.';
      per[side].push({ k, fib: best, tib: t });
    }
  }
  const side: LegSide = o.side ?? (per['dta.'].length >= per['esq.'].length ? 'dta.' : 'esq.');
  const rows = per[side];
  if (rows.length < 5) throw new Error(`Não encontrei o perónio ${side === 'dta.' ? 'direito' : 'esquerdo'} nesta TAC (são precisos a tíbia e o perónio em corte axial).`);
  rows.sort((a, b) => b.k - a.k); // cabeça (superior, z maior) primeiro
  const slices: FibulaSlice[] = rows.map(({ k, fib }) => {
    const z = org[2] + k * sz;
    const w = (fib.i1 - fib.i0 + 1) * sx, h = (fib.j1 - fib.j0 + 1) * sy;
    return { z, center: [org[0] + fib.cx * sx, org[1] + fib.cy * sy, z], diamMm: (w + h) / 2, areaMm2: fib.filled * px };
  });
  const zTop = slices[0].z, zBot = slices[slices.length - 1].z;
  // comprimento ao longo do eixo (soma dos passos entre centros)
  let lengthMm = 0;
  const cum = [0];
  for (let i = 1; i < slices.length; i++) {
    lengthMm += Math.hypot(...([0, 1, 2].map((a) => slices[i].center[a] - slices[i - 1].center[a]) as [number, number, number]));
    cum.push(lengthMm);
  }
  const truncated = { head: zTop >= org[2] + (nz - 2) * sz, ankle: zBot <= org[2] + sz };
  const fromMm = 60, toMm = Math.max(fromMm, lengthMm - 70);
  const inUse = slices.filter((_, i) => cum[i] >= fromMm && cum[i] <= toMm);
  const ds = (inUse.length ? inUse : slices).map((s) => s.diamMm);
  const diam = { min: Math.min(...ds), mean: ds.reduce((a, b) => a + b, 0) / ds.length, max: Math.max(...ds) };

  // ---------- perfurantes (com contraste)
  const notes: string[] = [];
  let contrastVotes = 0, tested = 0;
  const cands: { i: number; center: Vec3; toSkin: number }[] = [];
  const step = Math.max(1, Math.round(2 / sz));
  for (let r = 0; r < rows.length; r += step) {
    const { k, fib, tib } = rows[r];
    const fx = org[0] + fib.cx * sx, fy = org[1] + fib.cy * sy;
    const tx = org[0] + tib.cx * sx, ty = org[1] + tib.cy * sy;
    const lat = [fx - tx, fy - ty];
    const ll = Math.hypot(lat[0], lat[1]) || 1;
    lat[0] /= ll;
    lat[1] /= ll;
    const R = slices[r].diamMm / 2;
    // vasos realçados (fora do osso) até 40 mm do perónio
    const i0 = Math.max(0, Math.floor((fx - 40 - org[0]) / sx)), i1 = Math.min(nx - 1, Math.ceil((fx + 40 - org[0]) / sx));
    const j0 = Math.max(0, Math.floor((fy - 40 - org[1]) / sy)), j1 = Math.min(ny - 1, Math.ceil((fy + 40 - org[1]) / sy));
    const vm = new Uint8Array(sl);
    let peroneal = false;
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const v = vol.data[k * sl + j * nx + i];
        if (v < vesselHU || v >= boneHU + 300) continue;
        const x = org[0] + i * sx, y = org[1] + j * sy;
        const d = Math.hypot(x - fx, y - fy);
        if (d < R + 1.5) continue;
        vm[j * nx + i] = 1;
        if (d < R + 15) peroneal = true;
      }
    tested++;
    if (peroneal) contrastVotes++;
    for (const c of components2D(vm, nx, ny)) {
      const a = c.n * px;
      if (a < 0.6 || a > 12) continue;
      const x = org[0] + c.cx * sx, y = org[1] + c.cy * sy;
      const dx = x - fx, dy = y - fy;
      const d = Math.hypot(dx, dy);
      if (d < R + 8 || d > 38) continue;
      // septo crural posterior: lateral e posterior ao perónio (y+ = posterior)
      const dl = (dx * lat[0] + dy * lat[1]) / d;
      if (dl < 0.1 || dy / d < -0.35) continue;
      // distância à pele ao longo da direção do vaso
      let toSkin = 0;
      for (let t = 0; t < 80; t += 0.5) {
        const qx = x + (dx / d) * t, qy = y + (dy / d) * t;
        const qi = Math.round((qx - org[0]) / sx), qj = Math.round((qy - org[1]) / sy);
        if (qi < 0 || qj < 0 || qi >= nx || qj >= ny || vol.data[k * sl + qj * nx + qi] < -300) {
          toSkin = t;
          break;
        }
      }
      if (toSkin < 2) continue;
      cands.push({ i: r, center: [x, y, org[2] + k * sz], toSkin });
    }
  }
  const contrast = tested > 0 && contrastVotes / tested > 0.5;
  const perforators: Perforator[] = [];
  if (contrast) {
    // agrupa candidatos próximos em z (≤ 6 mm) e no plano (≤ 8 mm)
    const used = new Uint8Array(cands.length);
    for (let a = 0; a < cands.length; a++) {
      if (used[a]) continue;
      const grp = [a];
      used[a] = 1;
      for (let b = a + 1; b < cands.length; b++) {
        if (used[b]) continue;
        const last = cands[grp[grp.length - 1]];
        if (Math.abs(cands[b].center[2] - last.center[2]) <= 6 && Math.hypot(cands[b].center[0] - last.center[0], cands[b].center[1] - last.center[1]) <= 8) {
          grp.push(b);
          used[b] = 1;
        }
      }
      if (grp.length < 2) continue;
      const m = grp.map((g) => cands[g]);
      const c: Vec3 = [0, 1, 2].map((ax) => m.reduce((s, q) => s + q.center[ax], 0) / m.length) as Vec3;
      const iMid = m[Math.floor(m.length / 2)].i;
      perforators.push({ fromHeadMm: Math.round(cum[iMid]), center: c, toSkinMm: Math.round(Math.min(...m.map((q) => q.toSkin))), slices: m.length });
    }
    perforators.sort((a, b) => a.fromHeadMm - b.fromHeadMm);
    notes.push(perforators.length ? `${perforators.length} perfurante(s) septocutânea(s) candidata(s) — confirmar com Doppler.` : 'Com contraste, mas sem perfurantes septocutâneas visíveis: considerar ilha cutânea com perfurante musculocutânea ou só osso.');
  } else notes.push('Sem contraste arterial: perfurantes não avaliáveis (pedir angio-TC dos membros inferiores).');
  if (truncated.head || truncated.ankle) notes.push(`O exame não inclui ${truncated.head && truncated.ankle ? 'a cabeça nem o maléolo' : truncated.head ? 'a cabeça do perónio' : 'o maléolo'}: o comprimento e a zona utilizável estão subestimados.`);
  notes.push(`Zona utilizável ${Math.round(toMm - fromMm)} mm (poupa 60 mm proximais e 70 mm distais); diâmetro médio ${diam.mean.toFixed(1).replace('.', ',')} mm.`);
  return {
    side, slices, lengthMm: Math.round(lengthMm), truncated,
    usable: { fromMm, toMm: Math.round(toMm), lengthMm: Math.round(toMm - fromMm) },
    diam: { min: +diam.min.toFixed(1), mean: +diam.mean.toFixed(1), max: +diam.max.toFixed(1) },
    contrast, perforators, axis: slices.filter((_, i) => i % Math.max(1, Math.round(10 / sz)) === 0).map((s) => s.center), notes,
  };
}

/**
 * Posição da colheita: os segmentos (comprimentos em mm, incluindo `lead` antes do 1.º corte) colocados
 * a partir do fim distal da zona utilizável; diz que segmentos têm perfurante e a melhor ilha cutânea.
 */
export function harvestFit(r: LegFibulaResult, lengths: number[], lead = 10) {
  const need = lengths.reduce((a, b) => a + b, 0) + 2 * lead;
  const ok = need <= r.usable.lengthMm;
  // colheita encostada à zona distal (pedículo mais longo); se não couber, centra
  const start = ok ? r.usable.toMm - need : r.usable.fromMm;
  const segs: { from: number; to: number; perforators: number[] }[] = [];
  let x = start + lead;
  for (const L of lengths) {
    segs.push({ from: Math.round(x), to: Math.round(x + L), perforators: r.perforators.filter((p) => p.fromHeadMm >= x && p.fromHeadMm <= x + L).map((p) => p.fromHeadMm) });
    x += L;
  }
  const inHarvest = r.perforators.filter((p) => p.fromHeadMm >= start && p.fromHeadMm <= start + need);
  return {
    needMm: Math.round(need), ok, startMm: Math.round(start), segs,
    pedicleMm: Math.round(Math.max(0, start - 60)),
    skinPaddleAtMm: inHarvest.length ? inHarvest[Math.floor(inHarvest.length / 2)].fromHeadMm : null,
  };
}
