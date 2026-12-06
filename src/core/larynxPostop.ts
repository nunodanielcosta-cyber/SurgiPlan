/**
 * Laringe — planeado vs real: com a TAC pós-operatória registada na grelha da pré-operatória,
 * compara a peça planeada com o que foi de facto removido (cartilagens tiroide/cricoide/hioide, que
 * se veem bem na TAC), procura a prótese fonatória e mede a posição e o comprimento em relação à
 * punção planeada. O resultado alimenta o registo de desfechos.
 */
import { PROSTHESIS_SIZES } from './larynx';
import { posOf, round, type Grid } from './hnCommon';
import type { Vec3 } from './volume';

export interface LarynxPostopResult {
  /** cartilagem dentro da peça planeada (ml) e % que desapareceu na TAC pós-op */
  plannedCartMl: number;
  removedAsPlannedPct: number;
  /** cartilagem planeada que ainda lá está (ml) */
  residualCartMl: number;
  /** cartilagem fora do plano (até 15 mm) que desapareceu (ml) */
  extraRemovedMl: number;
  prosthesis: null | {
    center: Vec3;
    /** desvio da punção planeada (mm) e componentes (craniocaudal, lateral) */
    offsetMm: number;
    dzMm: number;
    dxMm: number;
    /** comprimento medido (extensão anteroposterior) e tamanho comercial mais próximo */
    lengthMm: number;
    nearestSize: number;
    voxels: number;
  };
  verdict: string[];
}

export interface LarynxPostopInput {
  grid: Grid;
  pre: Float32Array;
  post: Float32Array;
  /** máscara da peça planeada (1 = removido) */
  planned: Uint8Array;
  /** cartilagens pré-operatórias (máscara; 1 = cartilagem/hioide) — se null, usa HU ≥ cartHU */
  cartilage: Uint8Array | null;
  puncture?: Vec3 | null;
  prosthesisPlannedMm?: number | null;
  cartHU?: number;
  prosthesisHU?: number;
}

export function larynxPlannedVsActual(inp: LarynxPostopInput): LarynxPostopResult {
  const { grid: g, pre, post, planned } = inp;
  const [nx, ny, nz] = g.dims, sl = nx * ny, sp = g.spacing, o = g.origin;
  const vx = sp[0] * sp[1] * sp[2];
  const cartHU = inp.cartHU ?? 150;
  const thr = 0.65 * cartHU; // abaixo disto na TAC pós-op: já não há cartilagem
  // caixa da peça + 15 mm
  let i0 = nx, i1 = 0, j0 = ny, j1 = 0, k0 = nz, k1 = 0, nPlan = 0;
  for (let id = 0; id < planned.length; id++) {
    if (!planned[id]) continue;
    nPlan++;
    const i = id % nx, j = Math.floor(id / nx) % ny, k = Math.floor(id / sl);
    if (i < i0) i0 = i;
    if (i > i1) i1 = i;
    if (j < j0) j0 = j;
    if (j > j1) j1 = j;
    if (k < k0) k0 = k;
    if (k > k1) k1 = k;
  }
  if (!nPlan) throw new Error('Não há peça planeada: pré-visualize a laringectomia primeiro.');
  const pad = [0, 1, 2].map((a) => Math.ceil(15 / sp[a]));
  let pc = 0, gone = 0, extra = 0;
  for (let k = Math.max(0, k0 - pad[2]); k <= Math.min(nz - 1, k1 + pad[2]); k++)
    for (let j = Math.max(0, j0 - pad[1]); j <= Math.min(ny - 1, j1 + pad[1]); j++)
      for (let i = Math.max(0, i0 - pad[0]); i <= Math.min(nx - 1, i1 + pad[0]); i++) {
        const id = i + nx * (j + ny * k);
        const isCart = inp.cartilage ? inp.cartilage[id] === 1 : pre[id] >= cartHU && pre[id] < 1200;
        if (!isCart) continue;
        const absent = post[id] < thr;
        if (planned[id]) {
          pc++;
          if (absent) gone++;
        } else if (absent) extra++;
      }
  const removedAsPlannedPct = pc ? round((100 * gone) / pc, 0) : 0;
  const res: LarynxPostopResult = {
    plannedCartMl: round((pc * vx) / 1000, 2), removedAsPlannedPct, residualCartMl: round(((pc - gone) * vx) / 1000, 2), extraRemovedMl: round((extra * vx) / 1000, 2),
    prosthesis: null, verdict: [],
  };
  // ---------- prótese ----------
  if (inp.puncture) {
    const p = inp.puncture;
    const hu = inp.prosthesisHU ?? 300;
    const R = 25;
    const cand = new Set<number>();
    const ci = Math.round((p[0] - o[0]) / sp[0]), cj = Math.round((p[1] - o[1]) / sp[1]), ck = Math.round((p[2] - o[2]) / sp[2]);
    const r = [0, 1, 2].map((a) => Math.ceil(R / sp[a]));
    for (let k = Math.max(0, ck - r[2]); k <= Math.min(nz - 1, ck + r[2]); k++)
      for (let j = Math.max(0, cj - r[1]); j <= Math.min(ny - 1, cj + r[1]); j++)
        for (let i = Math.max(0, ci - r[0]); i <= Math.min(nx - 1, ci + r[0]); i++) {
          const id = i + nx * (j + ny * k);
          // denso na pós-op e não era osso/cartilagem densa na pré-op (exclui coluna)
          if (post[id] >= hu && pre[id] < hu) cand.add(id);
        }
    // maior componente conexo
    let best: number[] = [];
    const seen = new Set<number>();
    for (const s of cand) {
      if (seen.has(s)) continue;
      const comp: number[] = [];
      const q = [s];
      seen.add(s);
      while (q.length) {
        const c = q.pop()!;
        comp.push(c);
        for (const of of [1, -1, nx, -nx, sl, -sl]) {
          const n = c + of;
          if (cand.has(n) && !seen.has(n)) {
            seen.add(n);
            q.push(n);
          }
        }
      }
      if (comp.length > best.length) best = comp;
    }
    if (best.length * vx >= 8) {
      const ps = best.map((id) => posOf(g, id));
      const c: Vec3 = [0, 1, 2].map((a) => ps.reduce((s, q) => s + q[a], 0) / ps.length) as Vec3;
      const len = Math.max(...ps.map((q) => q[1])) - Math.min(...ps.map((q) => q[1])) + sp[1];
      const nearest = PROSTHESIS_SIZES.reduce((a, b) => (Math.abs(b - len) < Math.abs(a - len) ? b : a));
      res.prosthesis = {
        center: c.map((v) => round(v)) as Vec3, offsetMm: round(Math.hypot(c[0] - p[0], c[2] - p[2])), dzMm: round(c[2] - p[2]), dxMm: round(c[0] - p[0]),
        lengthMm: round(len), nearestSize: nearest, voxels: best.length,
      };
    }
  }
  // ---------- leitura ----------
  if (pc) {
    if (removedAsPlannedPct >= 90) res.verdict.push(`Peça conforme o plano: ${removedAsPlannedPct} % da cartilagem planeada removida.`);
    else res.verdict.push(`Só ${removedAsPlannedPct} % da cartilagem planeada foi removida (${res.residualCartMl} ml remanescente) — confirmar se é cartilagem residual ou reconstrução/calcificação.`);
  } else res.verdict.push('A peça planeada não inclui cartilagem visível: comparação limitada às partes moles.');
  if (res.extraRemovedMl > 0.5) res.verdict.push(`${res.extraRemovedMl} ml de cartilagem/hioide removidos fora do plano.`);
  if (inp.puncture && !res.prosthesis) res.verdict.push('Prótese fonatória não encontrada perto da punção planeada (≥ 300 HU).');
  if (res.prosthesis) {
    const pr = res.prosthesis;
    res.verdict.push(`Prótese a ${pr.offsetMm} mm da punção planeada (${pr.dzMm >= 0 ? '+' : ''}${pr.dzMm} mm craniocaudal); comprimento medido ${pr.lengthMm} mm (≈ ${pr.nearestSize} mm).`);
    if (inp.prosthesisPlannedMm) {
      const d = pr.nearestSize - inp.prosthesisPlannedMm;
      res.verdict.push(d === 0 ? 'Tamanho igual ao sugerido no plano.' : `Tamanho ${d > 0 ? 'maior' : 'menor'} do que o sugerido (${inp.prosthesisPlannedMm} mm).`);
    }
  }
  return res;
}
