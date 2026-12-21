/**
 * Ramos da carótida externa na angio-TAC, sem IA: segue o lúmen com contraste à volta do eixo carotídeo
 * (previsto pelo modelo ou segmentado), mede a bifurcação e procura os ramos anteriores que saem do eixo:
 *  - artéria tiroideia superior (desce para a tiroide): nasce da carótida externa, da bifurcação ou da comum;
 *  - artérias lingual e facial (sobem para a frente): separadas ou num tronco comum (linguofacial).
 * Só decide quando o contraste arterial é suficiente (lúmen ≥ 250 HU); caso contrário fica indeterminado.
 */
import type { Vec3 } from './volume';

export interface BranchVol {
  hu: ArrayLike<number>;
  dims: readonly number[];
  spacing: readonly number[];
  origin: readonly number[];
}

export interface BranchResult {
  status: 'resolvida' | 'indeterminada';
  reason?: string;
  /** HU médio do lúmen da carótida comum */
  lumenHU?: number;
  /** altura (z, LPS) medida da bifurcação */
  bifZ?: number;
  staOrigin?: 'carótida comum' | 'bifurcação' | 'carótida externa' | null;
  staPos?: Vec3;
  /** true = tronco linguofacial; false = lingual e facial separadas; null = não resolvido */
  linguofacial?: boolean | null;
  lfPos?: Vec3;
  branches: { kind: 'tiroideia superior' | 'anterior ascendente' | 'outro'; origin: Vec3; on: 'cca' | 'eca' | 'ica'; volMm3: number; lenMm: number }[];
}

const lerpZ = (pts: Vec3[], z: number): Vec3 | null => {
  if (!pts.length) return null;
  const P = [...pts].sort((a, b) => a[2] - b[2]);
  if (z < P[0][2] - 3 || z > P[P.length - 1][2] + 3) return null;
  if (z <= P[0][2]) return P[0];
  for (let i = 1; i < P.length; i++)
    if (P[i][2] >= z) {
      const a = P[i - 1], b = P[i], t = (z - a[2]) / Math.max(1e-6, b[2] - a[2]);
      return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), z];
    }
  return P[P.length - 1];
};

/**
 * @param side −1 = direita (x < midX), +1 = esquerda (LPS)
 * @param guess eixos previstos (pontos LPS) da carótida comum, interna e externa
 * @param bzGuess altura prevista da bifurcação
 */
export function ecaBranches(v: BranchVol, side: -1 | 1, midX: number, guess: { cca: Vec3[]; ica: Vec3[]; eca: Vec3[] }, bzGuess: number): BranchResult {
  const [nx, ny, nz] = v.dims, sp = v.spacing, o = v.origin, hu = v.hu;
  const none = (reason: string, extra: Partial<BranchResult> = {}): BranchResult => ({ status: 'indeterminada', reason, branches: [], ...extra });
  const K = (z: number) => Math.round((z - o[2]) / sp[2]);
  const I = (x: number) => Math.round((x - o[0]) / sp[0]);
  const J = (y: number) => Math.round((y - o[1]) / sp[1]);
  const X = (i: number) => o[0] + i * sp[0], Y = (j: number) => o[1] + j * sp[1], Z = (k: number) => o[2] + k * sp[2];
  const idx = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  const px = sp[0] * sp[1];

  // 2D: componente brilhante (≥ thr) mais próxima do ponto previsto, até R mm
  const blob2D = (k: number, c: Vec3, R: number, thr: number, hi: number) => {
    const ci = I(c[0]), cj = J(c[1]), ri = Math.ceil(R / sp[0]), rj = Math.ceil(R / sp[1]);
    const i0 = Math.max(0, ci - ri), i1 = Math.min(nx - 1, ci + ri), j0 = Math.max(0, cj - rj), j1 = Math.min(ny - 1, cj + rj);
    const w = i1 - i0 + 1, seen = new Uint8Array(w * (j1 - j0 + 1));
    const out: { n: number; cx: number; cy: number; m: number; d: number }[] = [];
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const v0 = hu[idx(i, j, k)];
        if (v0 < thr || v0 > hi || seen[i - i0 + w * (j - j0)]) continue;
        const st = [i, j];
        seen[i - i0 + w * (j - j0)] = 1;
        let n = 0, sx = 0, sy = 0, sm = 0;
        while (st.length) {
          const qj = st.pop()!, qi = st.pop()!;
          n++;
          sx += qi;
          sy += qj;
          sm += hu[idx(qi, qj, k)];
          for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const a = qi + di, b = qj + dj;
            if (a < i0 || a > i1 || b < j0 || b > j1 || seen[a - i0 + w * (b - j0)]) continue;
            const vv = hu[idx(a, b, k)];
            if (vv < thr || vv > hi) continue;
            seen[a - i0 + w * (b - j0)] = 1;
            st.push(a, b);
          }
        }
        const cx = X(sx / n), cy = Y(sy / n);
        out.push({ n, cx, cy, m: sm / n, d: Math.hypot(cx - c[0], cy - c[1]) });
      }
    return out;
  };

  // 1) lúmen da carótida comum abaixo da bifurcação prevista → contraste arterial?
  const ccaAxis: { p: Vec3; r: number }[] = [];
  let sumHU = 0;
  for (let z = bzGuess - 35; z <= bzGuess - 8; z += Math.max(sp[2], 2)) {
    const g = lerpZ(guess.cca, z), k = K(z);
    if (!g || k < 0 || k >= nz) continue;
    const c = blob2D(k, g, 18, 150, 900)
      .filter((b) => b.n * px >= 12 && b.n * px <= 150 && side * (b.cx - midX) > 10)
      .sort((a, b) => a.d - b.d)[0];
    if (!c) continue;
    ccaAxis.push({ p: [c.cx, c.cy, Z(k)], r: Math.sqrt((c.n * px) / Math.PI) });
    sumHU += c.m;
  }
  if (ccaAxis.length < 4) return none('lúmen da carótida comum não encontrado junto do modelo');
  const lumenHU = sumHU / ccaAxis.length;
  if (lumenHU < 250) return none(`contraste arterial insuficiente (lúmen ≈ ${lumenHU.toFixed(0)} HU; é precisa angio-TAC em fase arterial)`, { lumenHU });
  const thr = Math.max(150, 0.5 * lumenHU), hi = Math.max(800, 1.7 * lumenHU);

  // 2) bifurcação medida: subir pelo eixo até o lúmen se dividir em dois (≥ 8 mm² cada, ≥ 5 mm entre si)
  let last = ccaAxis[ccaAxis.length - 1].p, bifZ: number | null = null;
  const icaAxis: { p: Vec3; r: number }[] = [], ecaAxis: { p: Vec3; r: number }[] = [];
  for (let k = K(last[2]) + 1; k < Math.min(nz, K(bzGuess + 40)); k++) {
    const z = Z(k);
    const bl = blob2D(k, last, 16, thr, hi).filter((b) => b.n * px >= 4 && b.d < 14).sort((a, b) => b.n - a.n);
    if (!bl.length) break;
    const big = bl.filter((b) => b.n * px >= 8);
    if (bifZ === null && big.length >= 2 && Math.hypot(big[0].cx - big[1].cx, big[0].cy - big[1].cy) >= 5) bifZ = z;
    if (bifZ === null) {
      last = [bl[0].cx, bl[0].cy, z];
      ccaAxis.push({ p: last, r: Math.sqrt((bl[0].n * px) / Math.PI) });
      continue;
    }
    // acima da bifurcação: interna = mais posterior; externa = mais anterior
    const pIca = icaAxis.at(-1)?.p, pEca = ecaAxis.at(-1)?.p;
    let ica: (typeof bl)[0] | undefined, eca: (typeof bl)[0] | undefined;
    if (pIca && pEca) {
      ica = bl.filter((b) => b.n * px >= 6).sort((a, b) => Math.hypot(a.cx - pIca[0], a.cy - pIca[1]) - Math.hypot(b.cx - pIca[0], b.cy - pIca[1]))[0];
      eca = bl.filter((b) => b !== ica && b.n * px >= 3).sort((a, b) => Math.hypot(a.cx - pEca[0], a.cy - pEca[1]) - Math.hypot(b.cx - pEca[0], b.cy - pEca[1]))[0];
      if (ica && Math.hypot(ica.cx - pIca[0], ica.cy - pIca[1]) > 5) ica = undefined;
      if (eca && Math.hypot(eca.cx - pEca[0], eca.cy - pEca[1]) > 5) eca = undefined;
    } else if (big.length >= 2) {
      const [a, b] = big;
      [ica, eca] = a.cy > b.cy ? [a, b] : [b, a];
    }
    if (ica) icaAxis.push({ p: [ica.cx, ica.cy, z], r: Math.sqrt((ica.n * px) / Math.PI) });
    if (eca) ecaAxis.push({ p: [eca.cx, eca.cy, z], r: Math.sqrt((eca.n * px) / Math.PI) });
    if (!ica && !eca) break;
    last = ica ? [ica.cx, ica.cy, z] : last;
  }
  if (bifZ === null || ecaAxis.length < 4) return none('bifurcação carotídea não resolvida no lúmen com contraste', { lumenHU });

  // 3) lúmen 3D ligado ao eixo, numa caixa à volta da bifurcação
  const axis = [...ccaAxis.map((a) => ({ ...a, on: 'cca' as const })), ...icaAxis.map((a) => ({ ...a, on: 'ica' as const })), ...ecaAxis.map((a) => ({ ...a, on: 'eca' as const }))];
  const xs = axis.map((a) => a.p[0]), ys = axis.map((a) => a.p[1]);
  const bi0 = Math.max(0, I(Math.min(...xs) - 30)), bi1 = Math.min(nx - 1, I(Math.max(...xs) + 30));
  const bj0 = Math.max(0, J(Math.min(...ys) - 35)), bj1 = Math.min(ny - 1, J(Math.max(...ys) + 15));
  const bk0 = Math.max(0, K(bifZ - 30)), bk1 = Math.min(nz - 1, K(bifZ + 35));
  const bw = bi1 - bi0 + 1, bh = bj1 - bj0 + 1;
  const L = (i: number, j: number, k: number) => i - bi0 + bw * (j - bj0 + bh * (k - bk0));
  const inC = new Uint8Array(bw * bh * (bk1 - bk0 + 1));
  const st: number[] = [];
  for (const a of axis) {
    const i = I(a.p[0]), j = J(a.p[1]), k = K(a.p[2]);
    if (i < bi0 || i > bi1 || j < bj0 || j > bj1 || k < bk0 || k > bk1) continue;
    const vv = hu[idx(i, j, k)];
    if (vv >= thr && vv <= hi && !inC[L(i, j, k)]) {
      inC[L(i, j, k)] = 1;
      st.push(i, j, k);
    }
  }
  let nC = 0;
  while (st.length) {
    const k = st.pop()!, j = st.pop()!, i = st.pop()!;
    nC++;
    for (const [di, dj, dk] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const a = i + di, b = j + dj, c = k + dk;
      if (a < bi0 || a > bi1 || b < bj0 || b > bj1 || c < bk0 || c > bk1 || inC[L(a, b, c)]) continue;
      const vv = hu[idx(a, b, c)];
      if (vv < thr || vv > hi || side * (X(a) - midX) < 4) continue;
      inC[L(a, b, c)] = 1;
      st.push(a, b, c);
    }
  }
  if (nC * px * sp[2] > 40000) return none('o lúmen arterial funde-se com outras estruturas com contraste (fase tardia?)', { lumenHU, bifZ });

  // 4) voxels de ramo: longe do eixo (> raio + 2,5 mm); agrupados em ramos
  const near = (p: Vec3) => {
    let best = axis[0], bd = Infinity;
    for (const a of axis) {
      const d = Math.hypot(p[0] - a.p[0], p[1] - a.p[1], p[2] - a.p[2]);
      if (d < bd) {
        bd = d;
        best = a;
      }
    }
    return { a: best, d: bd };
  };
  const br = new Uint8Array(inC.length);
  for (let k = bk0; k <= bk1; k++)
    for (let j = bj0; j <= bj1; j++)
      for (let i = bi0; i <= bi1; i++) {
        if (!inC[L(i, j, k)]) continue;
        const n = near([X(i), Y(j), Z(k)]);
        if (n.d > n.a.r + 2.5) br[L(i, j, k)] = 1;
      }
  const branches: BranchResult['branches'] = [];
  const clusters: { vox: Vec3[]; origin: Vec3; on: 'cca' | 'eca' | 'ica'; c: Vec3 }[] = [];
  const vv3 = sp[0] * sp[1] * sp[2];
  for (let k = bk0; k <= bk1; k++)
    for (let j = bj0; j <= bj1; j++)
      for (let i = bi0; i <= bi1; i++) {
        if (br[L(i, j, k)] !== 1) continue;
        const vox: Vec3[] = [];
        const s2 = [i, j, k];
        br[L(i, j, k)] = 2;
        while (s2.length) {
          const c = s2.pop()!, b = s2.pop()!, a = s2.pop()!;
          vox.push([X(a), Y(b), Z(c)]);
          for (let dk = -1; dk <= 1; dk++)
            for (let dj = -1; dj <= 1; dj++)
              for (let di = -1; di <= 1; di++) {
                const a2 = a + di, b2 = b + dj, c2 = c + dk;
                if (a2 < bi0 || a2 > bi1 || b2 < bj0 || b2 > bj1 || c2 < bk0 || c2 > bk1 || br[L(a2, b2, c2)] !== 1) continue;
                br[L(a2, b2, c2)] = 2;
                s2.push(a2, b2, c2);
              }
        }
        if (vox.length * vv3 < 12) continue;
        // origem: o voxel do ramo mais perto do eixo
        let o0 = vox[0], od = Infinity, oa = axis[0];
        for (const p of vox) {
          const n = near(p);
          if (n.d - n.a.r < od) {
            od = n.d - n.a.r;
            o0 = p;
            oa = n.a;
          }
        }
        if (od > 4) continue; // não sai do eixo (vaso vizinho, p. ex. a veia)
        const c: Vec3 = [0, 0, 0];
        for (const p of vox) for (let q = 0; q < 3; q++) c[q] += p[q] / vox.length;
        let len = 0;
        for (const p of vox) len = Math.max(len, Math.hypot(p[0] - o0[0], p[1] - o0[1], p[2] - o0[2]));
        if (len < 6) continue;
        // um ramo que sai em ângulo agudo fica encostado ao tronco: prolonga-se a direção do troço proximal
        // (≤ 12 mm da saída, eixo principal) para trás até ao eixo do tronco
        const prox = vox.filter((p) => Math.hypot(p[0] - o0[0], p[1] - o0[1], p[2] - o0[2]) <= 12);
        const m: Vec3 = [0, 0, 0];
        for (const p of prox) for (let q = 0; q < 3; q++) m[q] += p[q] / prox.length;
        const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
        for (const p of prox) for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++) C[3 * r + q] += (p[r] - m[r]) * (p[q] - m[q]);
        let dir: Vec3 = [m[0] - o0[0] || 1e-3, m[1] - o0[1], m[2] - o0[2]];
        for (let it = 0; it < 30; it++) {
          const nd: Vec3 = [0, 1, 2].map((r) => C[3 * r] * dir[0] + C[3 * r + 1] * dir[1] + C[3 * r + 2] * dir[2]) as Vec3;
          const l = Math.hypot(...nd) || 1;
          dir = [nd[0] / l, nd[1] / l, nd[2] / l];
        }
        // sentido: da média para a saída
        if (dir[0] * (o0[0] - m[0]) + dir[1] * (o0[1] - m[1]) + dir[2] * (o0[2] - m[2]) < 0) dir = [-dir[0], -dir[1], -dir[2]];
        // origem = ponto de maior aproximação da linha ao eixo do tronco (onde o eixo do ramo o cruza)
        let org: Vec3 = o0, bestD = Infinity;
        for (let t = 0; t <= 25; t += 0.5) {
          const p: Vec3 = [m[0] + t * dir[0], m[1] + t * dir[1], m[2] + t * dir[2]];
          const n = near(p);
          if (n.d < bestD - 1e-6) {
            bestD = n.d;
            org = p;
            oa = n.a;
          } else if (n.d > bestD + 2) break;
        }
        clusters.push({ vox, origin: [oa.p[0], oa.p[1], org[2]], on: oa.on, c });
      }

  // 5) classificar: anterior (y menor) e a descer = tiroideia superior; anterior e a subir, da externa = lingual/facial
  let sta: (typeof clusters)[0] | null = null;
  const asc: (typeof clusters)[0][] = [];
  for (const cl of clusters) {
    const ant = cl.c[1] < cl.origin[1] - 3, medial = side * (cl.c[0] - cl.origin[0]) < 2;
    const desc = cl.c[2] < cl.origin[2] - 2;
    let kind: BranchResult['branches'][0]['kind'] = 'outro';
    if (ant && desc && medial && cl.on !== 'ica' && cl.origin[2] <= bifZ + 10) {
      kind = 'tiroideia superior';
      if (!sta || cl.vox.length > sta.vox.length) sta = cl;
    } else if (ant && !desc && cl.on === 'eca' && cl.origin[2] > bifZ && cl.origin[2] <= bifZ + 35) {
      kind = 'anterior ascendente';
      asc.push(cl);
    }
    let len = 0;
    for (const p of cl.vox) len = Math.max(len, Math.hypot(p[0] - cl.origin[0], p[1] - cl.origin[1], p[2] - cl.origin[2]));
    branches.push({ kind, origin: cl.origin, on: cl.on, volMm3: cl.vox.length * vv3, lenMm: len });
  }
  // bifZ é onde os dois lúmens já estão separados (≈ 3–4 mm acima da crista da bifurcação)
  const staOrigin = sta ? (sta.origin[2] < bifZ - 4 ? 'carótida comum' : sta.origin[2] <= bifZ + 1.5 ? 'bifurcação' : 'carótida externa') : null;

  // tronco comum: um só ramo anterior ascendente que, longe da origem (≥ 12 mm), se divide em dois
  let linguofacial: boolean | null = null, lfPos: Vec3 | undefined;
  const ascO = asc.sort((a, b) => a.origin[2] - b.origin[2]);
  if (ascO.length >= 2) {
    // duas saídas a ≥ 4 mm de altura uma da outra = lingual e facial separadas; mais perto = um tronco comum
    // (o tronco curto encostado à externa parte-se em dois grupos de voxels com a mesma origem)
    linguofacial = Math.abs(ascO[1].origin[2] - ascO[0].origin[2]) < 4;
    if (linguofacial) lfPos = ascO[0].origin;
  } else if (ascO.length >= 1) {
    const cl = ascO.sort((a, b) => b.vox.length - a.vox.length)[0];
    const far = cl.vox.filter((_, i) => i % Math.ceil(cl.vox.length / 4000) === 0).filter((p) => Math.hypot(p[0] - cl.origin[0], p[1] - cl.origin[1], p[2] - cl.origin[2]) >= 12);
    // componentes dos voxels distais (ligação ≤ 1,8 voxel)
    const lab = new Int32Array(far.length).fill(-1);
    let nComp = 0;
    const big: number[] = [];
    const lim = 1.8 * Math.max(sp[0], sp[1], sp[2]);
    for (let s = 0; s < far.length; s++) {
      if (lab[s] >= 0) continue;
      const q = [s];
      lab[s] = nComp;
      let n = 0;
      while (q.length) {
        const u = q.pop()!;
        n++;
        for (let t = 0; t < far.length; t++)
          if (lab[t] < 0 && Math.abs(far[t][0] - far[u][0]) <= lim && Math.abs(far[t][1] - far[u][1]) <= lim && Math.abs(far[t][2] - far[u][2]) <= lim) {
            lab[t] = nComp;
            q.push(t);
          }
      }
      big.push(n);
      nComp++;
    }
    const sizeable = big.filter((n) => n * vv3 >= 6).length;
    if (sizeable >= 2) {
      linguofacial = true;
      lfPos = cl.origin;
    }
  }
  return { status: 'resolvida', lumenHU, bifZ, staOrigin, staPos: sta?.origin, linguofacial, lfPos, branches };
}
