/**
 * Simulação de retalhos locais sobre a superfície cutânea.
 *
 * Modelo: a pele numa vizinhança do defeito é aplanada no plano tangente e tratada como uma rede
 * de molas (arestas da malha, comprimento de repouso = original). As incisões cortam a rede, o
 * defeito é excisado, o retalho é transposto segundo o desenho e os bordos são "suturados"
 * (restrições de coincidência). A rede é relaxada por dinâmica baseada em posições (PBD) e o
 * estiramento de cada aresta dá o mapa de tensão. Por fim, os vértices são reprojetados na pele.
 *
 * Limitações: modelo elástico linear isotrópico, sem descolamento diferencial, sem linhas de
 * tensão cutânea (RSTL) nem espessura — serve para comparar desenhos, não para prever necrose.
 */
import type { Vec3 } from './volume';

export type FlapType = 'advancement' | 'rotation' | 'rhomboid' | 'primary' | 'bilobed' | 'vy' | 'nasolabial';
export type P2 = [number, number];

export interface FlapParams {
  type: FlapType;
  /** raio do defeito (mm) */
  radius: number;
  /** avanço: comprimento do retalho / diâmetro do defeito; rotação: raio do arco / raio do defeito */
  ratio: number;
}

export interface FlapDesign {
  defect: P2[];
  flap: P2[];
  incisions: P2[][];
  /** posição final de um ponto do retalho */
  transform: (p: P2) => P2;
  /** fração do movimento aplicada a um ponto do retalho (1 = bordo livre, 0 = base) */
  blend: (p: P2) => number;
  /** dimensão característica (mm) */
  size: number;
  /**
   * encerramento direto (da ferida ou da zona dadora) ao longo de um eixo a→b: cada bordo do lado esquerdo
   * do eixo (até w mm) é suturado ao ponto espelhado do lado oposto
   */
  mirrors?: { a: P2; b: P2; w: number }[];
}

/**
 * Modelo de pele (opcional): não linear (curva J — macia a pequenas deformações, rígida acima de
 * ~25 %; quase sem resistência à compressão, que forma pregas), anisotrópico (mais rígida ao longo
 * das linhas de tensão RSTL, mais extensível perpendicularmente) e com descolamento: fora do raio
 * descolado a pele está aderente aos planos profundos.
 */
export interface SkinModel {
  /** ângulo das RSTL no referencial do desenho (graus; 0 = eixo x do retalho); null = isotrópica */
  rstlDeg?: number | null;
  /** rigidez ao longo das RSTL / perpendicular (≥ 1) */
  anisotropy?: number;
  nonlinear?: boolean;
  /** raio descolado à volta do desenho (mm); fora dele a pele fica presa ao plano profundo */
  undermineMm?: number;
  /** força de aderência fora da zona descolada (0–1 por iteração) */
  tether?: number;
}

const rot = (p: P2, c: P2, a: number): P2 => {
  const s = Math.sin(a), co = Math.cos(a);
  const x = p[0] - c[0], y = p[1] - c[1];
  return [c[0] + x * co - y * s, c[1] + x * s + y * co];
};
const arc = (c: P2, R: number, a0: number, a1: number, n = 24): P2[] => {
  const out: P2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    out.push([c[0] + R * Math.cos(a), c[1] + R * Math.sin(a)]);
  }
  return out;
};

/**
 * Desenhos em coordenadas locais (mm): defeito centrado na origem, eixo +x = direção do retalho.
 */
export function designFlap(p: FlapParams): FlapDesign {
  const r = p.radius;
  switch (p.type) {
    case 'advancement': {
      // retalho de avanço unipediculado (retangular): defeito quadrado 2r × 2r
      const L = Math.max(0.5, p.ratio) * 2 * r;
      return {
        defect: [[-r, -r], [r, -r], [r, r], [-r, r]],
        flap: [[r, -r], [r + L, -r], [r + L, r], [r, r]],
        incisions: [[[r, -r], [r + L, -r]], [[r, r], [r + L, r]]],
        transform: (q) => [q[0] - 2 * r, q[1]],
        blend: (q) => Math.max(0, Math.min(1, 1 - (q[0] - r) / L)),
        size: L + 2 * r,
      };
    }
    case 'rotation': {
      // Retalho de rotação: o defeito é convertido num triângulo isósceles (base 2r, ápice A).
      // O arco de incisão (raio R, centro em A) parte do canto do triângulo; o retalho roda em
      // torno de A o ângulo que leva o lado direito do triângulo sobre o lado esquerdo.
      const R = Math.max(2, p.ratio) * r;
      const H = Math.sqrt(R * R - r * r);
      const A: P2 = [0, r - H];
      const theta = 2 * Math.atan2(r, H);
      const phi0 = Math.atan2(H, r); // canto superior direito visto de A
      const phi1 = phi0 - (5 * Math.PI) / 6; // arco de 150°
      return {
        defect: [[-r, r], A, [r, r]],
        flap: [A, ...arc(A, R, phi1, phi0)],
        incisions: [arc(A, R, phi0, phi1)],
        transform: (q) => rot(q, A, theta),
        blend: () => 1,
        size: 2 * R,
      };
    }
    case 'primary': {
      // encerramento direto fusiforme (elipse 3:1 por omissão) ao longo do eixo x
      const L = Math.max(2, p.ratio) * 2 * r;
      const pts: P2[] = [];
      const n = 32;
      for (let i = 0; i <= n; i++) {
        const x = -L / 2 + (L * i) / n;
        pts.push([x, r * (1 - (2 * x / L) ** 2)]);
      }
      for (let i = n - 1; i > 0; i--) {
        const x = -L / 2 + (L * i) / n;
        pts.push([x, -r * (1 - (2 * x / L) ** 2)]);
      }
      return { defect: pts, flap: [], incisions: [], transform: (q) => q, blend: () => 0, size: L, mirrors: [{ a: [-L / 2, 0], b: [L / 2, 0], w: 1.5 * r }] };
    }
    case 'bilobed': {
      // Zitelli: pivô a r do bordo do defeito; lobo 1 (= defeito) a 45°, lobo 2 (mais estreito, alongado)
      // a 90°; ambos rodam 45° à volta do pivô; a zona dadora do lobo 2 fecha-se diretamente
      const Pv: P2 = [0, -2 * r];
      const polar = (q: P2) => [Math.hypot(q[0] - Pv[0], q[1] - Pv[1]), Math.atan2(q[1] - Pv[1], q[0] - Pv[0])];
      const at = (rho: number, phi: number): P2 => [Pv[0] + rho * Math.cos(phi), Pv[1] + rho * Math.sin(phi)];
      const c1 = at(2 * r, Math.PI / 4);
      const k2 = Math.max(1, p.ratio); // comprimento do lobo 2 / raio do defeito
      const c2 = at(2 * r + 0.5 * (k2 - 1) * r, 0);
      const a2 = 0.5 * (k2 + 1) * r, b2 = 0.8 * r; // semi-eixos (radial, tangencial) do lobo 2
      const inLobe = (q: P2) => {
        if (Math.hypot(q[0] - c1[0], q[1] - c1[1]) <= r) return 1;
        const dx = q[0] - c2[0], dy = q[1] - c2[1];
        return (dx / a2) ** 2 + (dy / b2) ** 2 <= 1 ? 2 : 0;
      };
      const inDef = (q: P2) => Math.hypot(q[0], q[1]) <= r;
      const outer: P2[] = [], inner: P2[] = [], fromDef: boolean[] = [];
      const phiMin = -Math.atan2(b2, 2 * r + 0.5 * (k2 - 1) * r) * 1.05, phiMax = Math.PI / 2;
      const N = 60;
      for (let i = 0; i <= N; i++) {
        const phi = phiMin + ((phiMax - phiMin) * i) / N;
        let far = 1.05 * r, dom = false;
        for (let rho = r; rho <= 2 * r + (k2 + 1) * r; rho += r / 40) {
          const q = at(rho, phi);
          if (inLobe(q)) { far = rho; dom = false; }
          else if (inDef(q)) { far = rho; dom = true; }
        }
        outer.push(at(Math.max(far, 1.05 * r), phi));
        fromDef.push(dom);
        inner.push(at(r, phi));
      }
      const inc: P2[] = [];
      for (let i = 0; i <= N; i++) if (!fromDef[i]) inc.push(outer[i]);
      inc.unshift(inner[0]);
      const ang = Math.PI / 4;
      return {
        defect: arc([0, 0], r, 0, 2 * Math.PI, 40).slice(0, 40),
        flap: [...outer, ...inner.reverse()],
        incisions: [inc],
        transform: (q) => rot(q, Pv, ang),
        blend: (q) => (polar(q)[0] < 1.2 * r ? 0.6 : 1),
        size: 2 * r + (k2 + 1) * r + 2 * r,
        mirrors: [{ a: at(2 * r, 0), b: at(2 * r + (k2 + 1.2) * r, 0), w: b2 * 1.3 }],
      };
    }
    case 'vy': {
      // V-Y: ilha triangular (pedículo subcutâneo) avança 2r para o defeito; o vértice fecha-se em Y
      const L = Math.max(1.5, p.ratio) * 2 * r;
      const A: P2 = [0, -r], B: P2 = [L, 0], C: P2 = [0, r];
      return {
        defect: arc([0, 0], r, 0, 2 * Math.PI, 40).slice(0, 40),
        flap: [A, B, C],
        incisions: [[A, B, C]],
        transform: (q) => [q[0] - 1.8 * r, q[1]],
        blend: () => 1,
        size: L + r,
        mirrors: [{ a: [Math.max(r, L - 2.2 * r), 0], b: [L + 1, 0], w: r }],
      };
    }
    case 'nasolabial': {
      // transposição de base superior, ao lado do defeito; roda 90° à volta do canto superior interno;
      // a zona dadora fecha-se diretamente ao longo do sulco
      const L = Math.max(1.2, p.ratio) * 2 * r;
      const P: P2 = [r, r];
      const tip = arc([2 * r, r - L], r, Math.PI, 2 * Math.PI, 12);
      const flap: P2[] = [[r, r], [r, r - L], ...tip, [3 * r, r - L], [3 * r, r]];
      return {
        defect: arc([0, 0], r, 0, 2 * Math.PI, 40).slice(0, 40),
        flap,
        incisions: [[[r, r], [r, r - L], ...tip, [3 * r, r - L], [3 * r, r]]],
        transform: (q) => rot(q, P, -Math.PI / 2),
        blend: () => 1,
        size: L + 3 * r,
        mirrors: [{ a: [2 * r, r - L - r], b: [2 * r, r], w: 1.3 * r }],
      };
    }
    case 'rhomboid': {
      // Limberg: losango 60°/120° de lado a; retalho adjacente, rodado 60° em torno de R
      const a = 2 * r;
      const h = (a * Math.sqrt(3)) / 2;
      const Lv: P2 = [-h, 0], T: P2 = [0, a / 2], Rv: P2 = [h, 0], B: P2 = [0, -a / 2];
      const E: P2 = [0, a / 2 + a], F: P2 = [h, a];
      const ang = Math.PI / 3;
      return {
        defect: [Lv, B, Rv, T],
        flap: [T, Rv, F, E],
        incisions: [[T, E], [E, F]],
        transform: (q) => rot(q, Rv, ang),
        blend: () => 1,
        size: 2.5 * a,
      };
    }
  }
}

// ---------------------------------------------------------------- utilitários 2D
export function pointInPoly(x: number, y: number, poly: P2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function segIntersect(a: P2, b: P2, c: P2, d: P2): boolean {
  const o = (p: P2, q: P2, r: P2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return d1 * d2 < 0 && d3 * d4 < 0;
}
function polyArea(p: P2[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) / 2;
}

// ---------------------------------------------------------------- simulação 2D

export interface Sheet2D {
  /** posições 2D (x0,y0,x1,y1,…) */
  pos: Float64Array;
  /** triângulos */
  tris: Uint32Array;
  /** vértices fixos (bordo exterior da zona simulada) */
  fixed: Uint8Array;
}

export interface FlapResult {
  /** posições finais 2D */
  pos: Float64Array;
  /** estiramento médio por vértice (0.1 = 10 %) */
  strain: Float32Array;
  /** vértices excisados (defeito) */
  removed: Uint8Array;
  /** vértices do retalho */
  inFlap: Uint8Array;
  /** triângulos a desenhar (sem os excisados nem os que atravessam incisões abertas) */
  tris: Uint32Array;
  metrics: {
    defectAreaCm2: number;
    flapAreaCm2: number;
    /** percentil 95 do estiramento nas arestas (%) */
    p95StrainPct: number;
    /** percentil 99 (%) */
    p99StrainPct: number;
    /** estiramento médio junto às suturas (%) */
    sutureStrainPct: number;
    /** fração dos bordos da ferida que ficaram aproximados (<1 mm) */
    closedPct: number;
    sutures: number;
    /** força relativa nas suturas (estiramento ponderado pela rigidez direcional e pela curva J) */
    sutureTensionIdx: number;
    /** área com estiramento > 30 % (sofrimento/necrose provável) */
    highStrainCm2: number;
    /** área comprimida (< −12 %): pregas / «dog-ears» prováveis */
    dogEarCm2: number;
  };
  sutures: [number, number][];
}

export function simulateFlap2D(sheet: Sheet2D, d: FlapDesign, iterations = 250, model?: SkinModel): FlapResult {
  const n = sheet.pos.length / 2;
  const P0 = sheet.pos;
  const pos = new Float64Array(P0);
  const removed = new Uint8Array(n);
  const inFlap = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const x = P0[2 * i], y = P0[2 * i + 1];
    if (pointInPoly(x, y, d.defect)) removed[i] = 1;
    else if (pointInPoly(x, y, d.flap)) inFlap[i] = 1;
  }
  const incSegs: [P2, P2][] = [];
  for (const pl of d.incisions) for (let k = 0; k + 1 < pl.length; k++) incSegs.push([pl[k], pl[k + 1]]);

  // arestas únicas
  const edgeSet = new Map<number, number>();
  const ea: number[] = [], eb: number[] = [];
  const cut: boolean[] = [];
  const addEdge = (a: number, b: number) => {
    if (a > b) [a, b] = [b, a];
    const key = a * n + b;
    if (edgeSet.has(key)) return;
    edgeSet.set(key, ea.length);
    ea.push(a);
    eb.push(b);
    const A: P2 = [P0[2 * a], P0[2 * a + 1]], B: P2 = [P0[2 * b], P0[2 * b + 1]];
    let c = removed[a] === 1 || removed[b] === 1;
    // a incisão separa o retalho do tecido vizinho
    if (!c && inFlap[a] !== inFlap[b]) for (const [s0, s1] of incSegs) if (segIntersect(A, B, s0, s1) || nearSeg(A, B, s0, s1)) { c = true; break; }
    if (!c) for (const [s0, s1] of incSegs) if (segIntersect(A, B, s0, s1)) { c = true; break; }
    cut.push(c);
  };
  for (let t = 0; t < sheet.tris.length; t += 3) {
    const a = sheet.tris[t], b = sheet.tris[t + 1], c = sheet.tris[t + 2];
    addEdge(a, b);
    addEdge(b, c);
    addEdge(c, a);
  }
  const m = ea.length;
  const rest = new Float64Array(m);
  for (let e = 0; e < m; e++) rest[e] = Math.hypot(P0[2 * eb[e]] - P0[2 * ea[e]], P0[2 * eb[e] + 1] - P0[2 * ea[e] + 1]);

  // bordos da ferida: vértices não excisados que perderam alguma aresta
  const boundary = new Uint8Array(n);
  for (let e = 0; e < m; e++)
    if (cut[e]) {
      if (!removed[ea[e]]) boundary[ea[e]] = 1;
      if (!removed[eb[e]]) boundary[eb[e]] = 1;
    }

  // posição inicial: retalho transposto
  for (let i = 0; i < n; i++)
    if (inFlap[i] && !sheet.fixed[i]) {
      const p: P2 = [P0[2 * i], P0[2 * i + 1]];
      const q = d.transform(p);
      const w = d.blend(p);
      pos[2 * i] = p[0] + (q[0] - p[0]) * w;
      pos[2 * i + 1] = p[1] + (q[1] - p[1]) * w;
    }

  // suturas: cada vértice de bordo do retalho → vértice de bordo exterior mais próximo do seu destino
  // (encerramento direto: bordo superior → ponto espelhado do bordo inferior)
  const mirrorSutures: [number, number][] = [];
  for (const mr of d.mirrors ?? []) {
    const ax = mr.b[0] - mr.a[0], ay = mr.b[1] - mr.a[1];
    const len = Math.hypot(ax, ay) || 1, ux = ax / len, uy = ay / len;
    // coordenadas no eixo: u ao longo, v perpendicular (positivo à esquerda)
    const uv = (i: number) => {
      const dx = P0[2 * i] - mr.a[0], dy = P0[2 * i + 1] - mr.a[1];
      return [dx * ux + dy * uy, -dx * uy + dy * ux];
    };
    const cand = (i: number) => boundary[i] && !inFlap[i];
    const neg: number[] = [];
    for (let i = 0; i < n; i++) {
      if (!cand(i)) continue;
      const [u, v] = uv(i);
      if (u >= -1 && u <= len + 1 && v < 0 && v >= -mr.w) neg.push(i);
    }
    const tolM = Math.max(2, 0.6 * mr.w);
    for (let i = 0; i < n; i++) {
      if (!cand(i)) continue;
      const [u, v] = uv(i);
      if (u < 0 || u > len || v < 0 || v > mr.w) continue;
      let best = -1, bd = tolM;
      for (const o2 of neg) {
        const [u2, v2] = uv(o2);
        const dd = Math.hypot(u2 - u, v2 + v);
        if (dd < bd) { bd = dd; best = o2; }
      }
      if (best >= 0) mirrorSutures.push([i, best]);
    }
  }
  const outer: number[] = [];
  for (let i = 0; i < n; i++) if (boundary[i] && !inFlap[i]) outer.push(i);
  const tol = 0.22 * d.size;
  const sutures: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    if (!boundary[i] || !inFlap[i]) continue;
    const tx = pos[2 * i], ty = pos[2 * i + 1];
    let best = -1, bd = tol;
    for (const o of outer) {
      const dd = Math.hypot(P0[2 * o] - tx, P0[2 * o + 1] - ty);
      if (dd < bd) {
        bd = dd;
        best = o;
      }
    }
    if (best >= 0) sutures.push([i, best]);
  }
  sutures.push(...mirrorSutures);

  // PBD (Gauss-Seidel): molas + suturas; vértices fixos imóveis
  const inv = (i: number) => (sheet.fixed[i] || removed[i] ? 0 : 1);
  // modelo de pele: rigidez direcional por aresta, curva J, aderência fora da zona descolada
  const kDir = new Float64Array(m).fill(1);
  const tethered = new Uint8Array(n);
  const tether = model ? Math.max(0, Math.min(1, model.tether ?? 0.08)) : 0;
  if (model) {
    if (model.rstlDeg !== null && model.rstlDeg !== undefined) {
      const a0 = (model.rstlDeg * Math.PI) / 180, an = Math.max(1, model.anisotropy ?? 1.6);
      for (let e = 0; e < m; e++) {
        const ang = Math.atan2(P0[2 * eb[e] + 1] - P0[2 * ea[e] + 1], P0[2 * eb[e]] - P0[2 * ea[e]]) - a0;
        const c2 = Math.cos(ang) ** 2;
        kDir[e] = c2 + (1 - c2) / an;
      }
    }
    const und = model.undermineMm ?? 0.55 * d.size;
    for (let i = 0; i < n; i++) if (!inFlap[i] && Math.hypot(P0[2 * i], P0[2 * i + 1]) > und) tethered[i] = 1;
  }
  const nonlinear = !!model?.nonlinear;
  if (model) iterations = Math.max(iterations, 320);
  for (let it = 0; it < iterations; it++) {
    for (let e = 0; e < m; e++) {
      if (cut[e]) continue;
      const a = ea[e], b = eb[e];
      const wa = inv(a), wb = inv(b);
      if (wa + wb === 0) continue;
      const dx = pos[2 * b] - pos[2 * a], dy = pos[2 * b + 1] - pos[2 * a + 1];
      const len = Math.hypot(dx, dy) || 1e-9;
      let k = 0.9 * kDir[e];
      if (nonlinear) {
        const st = len / rest[e] - 1;
        k *= st < 0 ? 0.15 : Math.min(1, 0.35 + 6 * st * st);
      }
      const c = ((len - rest[e]) / len) * k;
      const ka = (wa / (wa + wb)) * c, kb = (wb / (wa + wb)) * c;
      pos[2 * a] += dx * ka;
      pos[2 * a + 1] += dy * ka;
      pos[2 * b] -= dx * kb;
      pos[2 * b + 1] -= dy * kb;
    }
    for (const [a, b] of sutures) {
      const wa = inv(a), wb = inv(b);
      if (wa + wb === 0) continue;
      const dx = pos[2 * b] - pos[2 * a], dy = pos[2 * b + 1] - pos[2 * a + 1];
      pos[2 * a] += (dx * wa) / (wa + wb);
      pos[2 * a + 1] += (dy * wa) / (wa + wb);
      pos[2 * b] -= (dx * wb) / (wa + wb);
      pos[2 * b + 1] -= (dy * wb) / (wa + wb);
    }
    if (tether > 0)
      for (let i = 0; i < n; i++)
        if (tethered[i] && inv(i)) {
          pos[2 * i] += (P0[2 * i] - pos[2 * i]) * tether;
          pos[2 * i + 1] += (P0[2 * i + 1] - pos[2 * i + 1]) * tether;
        }
  }

  // estiramento
  const strain = new Float32Array(n);
  const cnt = new Uint16Array(n);
  const edgeStrain: number[] = [];
  // estatísticas só na zona operatória (até 0,75 × dimensão do desenho)
  const zone = 0.75 * d.size;
  for (let e = 0; e < m; e++) {
    if (cut[e]) continue;
    const a = ea[e], b = eb[e];
    const len = Math.hypot(pos[2 * b] - pos[2 * a], pos[2 * b + 1] - pos[2 * a + 1]);
    const s = rest[e] > 1e-6 ? len / rest[e] - 1 : 0;
    const mx = (P0[2 * a] + P0[2 * b]) / 2, my = (P0[2 * a + 1] + P0[2 * b + 1]) / 2;
    if (Math.hypot(mx, my) <= zone) edgeStrain.push(s);
    strain[a] += s;
    strain[b] += s;
    cnt[a]++;
    cnt[b]++;
  }
  for (let i = 0; i < n; i++) if (cnt[i]) strain[i] /= cnt[i];
  const sorted = edgeStrain.slice().sort((x, y) => x - y);
  const p95 = sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 0;
  let ss = 0, sc = 0, closed = 0;
  for (const [a, b] of sutures) {
    ss += strain[a] + strain[b];
    sc += 2;
    if (Math.hypot(pos[2 * a] - pos[2 * b], pos[2 * a + 1] - pos[2 * b + 1]) < 1) closed++;
  }
  let flapBoundary = 0;
  for (let i = 0; i < n; i++) if (boundary[i] && inFlap[i]) flapBoundary++;

  // tensão (força relativa) junto às suturas: rigidez direcional × curva J × estiramento
  const sutV = new Uint8Array(n);
  for (const [a, b] of sutures) { sutV[a] = 1; sutV[b] = 1; }
  let tsum = 0, tcnt = 0;
  for (let e = 0; e < m; e++) {
    if (cut[e] || !(sutV[ea[e]] || sutV[eb[e]])) continue;
    const a = ea[e], b = eb[e];
    const st = Math.hypot(pos[2 * b] - pos[2 * a], pos[2 * b + 1] - pos[2 * a + 1]) / (rest[e] || 1) - 1;
    if (st <= 0) { tcnt++; continue; }
    tsum += kDir[e] * (nonlinear ? st * (0.35 + 2 * st * st) / 0.35 : st);
    tcnt++;
  }

  // áreas de estiramento alto (> 30 %) e de compressão (pregas, < −12 %) na zona operatória
  let highA = 0, dogA = 0;
  for (let t = 0; t < sheet.tris.length; t += 3) {
    const a = sheet.tris[t], b = sheet.tris[t + 1], c = sheet.tris[t + 2];
    if (removed[a] || removed[b] || removed[c]) continue;
    const area = Math.abs((P0[2 * b] - P0[2 * a]) * (P0[2 * c + 1] - P0[2 * a + 1]) - (P0[2 * c] - P0[2 * a]) * (P0[2 * b + 1] - P0[2 * a + 1])) / 2;
    const sm = (strain[a] + strain[b] + strain[c]) / 3;
    if (sm > 0.3) highA += area;
    else if (sm < -0.12 && Math.hypot(P0[2 * a], P0[2 * a + 1]) <= zone) dogA += area;
  }

  // triângulos visíveis: sem vértices excisados e sem arestas cortadas
  const keep: number[] = [];
  const isCut = (a: number, b: number) => {
    if (a > b) [a, b] = [b, a];
    return cut[edgeSet.get(a * n + b)!];
  };
  for (let t = 0; t < sheet.tris.length; t += 3) {
    const a = sheet.tris[t], b = sheet.tris[t + 1], c = sheet.tris[t + 2];
    if (removed[a] || removed[b] || removed[c]) continue;
    if (isCut(a, b) || isCut(b, c) || isCut(c, a)) continue;
    keep.push(a, b, c);
  }

  return {
    pos,
    strain,
    removed,
    inFlap,
    tris: Uint32Array.from(keep),
    sutures,
    metrics: {
      defectAreaCm2: polyArea(d.defect) / 100,
      flapAreaCm2: polyArea(d.flap) / 100,
      p95StrainPct: p95 * 100,
      p99StrainPct: (sorted.length ? sorted[Math.floor(sorted.length * 0.99)] : 0) * 100,
      sutureStrainPct: sc ? (ss / sc) * 100 : 0,
      closedPct: flapBoundary + mirrorSutures.length ? (100 * closed) / (flapBoundary + mirrorSutures.length) : 0,
      sutures: sutures.length,
      highStrainCm2: highA / 100,
      sutureTensionIdx: tcnt ? (100 * tsum) / tcnt : 0,
      dogEarCm2: dogA / 100,
    },
  };
}

/** Uma aresta que atravessa (ou toca) uma linha de incisão. */
function nearSeg(a: P2, b: P2, s0: P2, s1: P2): boolean {
  const mid: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const dx = s1[0] - s0[0], dy = s1[1] - s0[1];
  const L2 = dx * dx + dy * dy || 1;
  let t = ((mid[0] - s0[0]) * dx + (mid[1] - s0[1]) * dy) / L2;
  t = Math.max(0, Math.min(1, t));
  const px = s0[0] + t * dx - mid[0], py = s0[1] + t * dy - mid[1];
  return Math.hypot(px, py) < 0.25 * Math.hypot(b[0] - a[0], b[1] - a[1]);
}

// ---------------------------------------------------------------- ligação à superfície 3D

export interface Frame {
  origin: Vec3;
  normal: Vec3;
  e1: Vec3;
  e2: Vec3;
}

/** Referencial tangente no centro do defeito; ângulo 0 = direção superior projetada. */
export function tangentFrame(origin: Vec3, normal: Vec3, angleDeg: number): Frame {
  const n = normalize(normal);
  let ref: Vec3 = [0, 0, 1];
  if (Math.abs(dot(ref, n)) > 0.9) ref = [0, -1, 0];
  let e1 = normalize(sub(ref, scale(n, dot(ref, n))));
  const e2a = cross(n, e1);
  const a = (angleDeg * Math.PI) / 180;
  e1 = normalize(add(scale(e1, Math.cos(a)), scale(e2a, Math.sin(a))));
  const e2 = cross(n, e1);
  return { origin, normal: n, e1, e2 };
}

export function toLocal(f: Frame, p: Vec3): [number, number, number] {
  const d = sub(p, f.origin);
  return [dot(d, f.e1), dot(d, f.e2), dot(d, f.normal)];
}
export function fromLocal(f: Frame, x: number, y: number, h: number): Vec3 {
  return add(add(add(f.origin, scale(f.e1, x)), scale(f.e2, y)), scale(f.normal, h));
}

export interface SkinMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

export interface FlapPatch {
  /** índices na malha da pele dos vértices da zona simulada */
  vertexIds: Uint32Array;
  sheet: Sheet2D;
  /** altura original (ao longo da normal do referencial) de cada vértice */
  height: Float64Array;
}

/**
 * Extrai a zona de pele a simular: vértices até `radius` mm do centro, virados para o mesmo lado,
 * ligados ao vértice central. O anel exterior fica fixo.
 */
export function extractPatch(mesh: SkinMesh, f: Frame, radius: number): FlapPatch {
  const nv = mesh.positions.length / 3;
  const P = mesh.positions, N = mesh.normals;
  const cand = new Int32Array(nv).fill(-1);
  let center = -1, cd = Infinity;
  for (let v = 0; v < nv; v++) {
    const p: Vec3 = [P[3 * v], P[3 * v + 1], P[3 * v + 2]];
    const d = Math.hypot(p[0] - f.origin[0], p[1] - f.origin[1], p[2] - f.origin[2]);
    if (d > radius) continue;
    if (N[3 * v] * f.normal[0] + N[3 * v + 1] * f.normal[1] + N[3 * v + 2] * f.normal[2] < 0.1) continue;
    cand[v] = 0;
    if (d < cd) {
      cd = d;
      center = v;
    }
  }
  if (center < 0) throw new Error('Não foi encontrada pele no ponto escolhido.');
  // adjacência só entre candidatos
  const adj = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    if (cand[a] < 0 || cand[b] < 0) return;
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
  };
  const I = mesh.indices;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2];
    link(a, b); link(b, a); link(b, c); link(c, b); link(a, c); link(c, a);
  }
  // componente ligada ao centro
  const local = new Map<number, number>();
  const order: number[] = [center];
  local.set(center, 0);
  for (let h = 0; h < order.length; h++)
    for (const w of adj.get(order[h]) ?? [])
      if (!local.has(w)) {
        local.set(w, order.length);
        order.push(w);
      }
  const n = order.length;
  const pos = new Float64Array(2 * n);
  const height = new Float64Array(n);
  const fixed = new Uint8Array(n);
  order.forEach((v, i) => {
    const [x, y, h] = toLocal(f, [P[3 * v], P[3 * v + 1], P[3 * v + 2]]);
    pos[2 * i] = x;
    pos[2 * i + 1] = y;
    height[i] = h;
    if (Math.hypot(P[3 * v] - f.origin[0], P[3 * v + 1] - f.origin[1], P[3 * v + 2] - f.origin[2]) > radius * 0.85) fixed[i] = 1;
  });
  const tris: number[] = [];
  for (let t = 0; t < I.length; t += 3) {
    const a = local.get(I[t]), b = local.get(I[t + 1]), c = local.get(I[t + 2]);
    if (a === undefined || b === undefined || c === undefined) continue;
    tris.push(a, b, c);
  }
  // vértices sem triângulos no bordo: fixos
  return { vertexIds: Uint32Array.from(order), sheet: { pos, tris: Uint32Array.from(tris), fixed }, height };
}

// vetores
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Cor do mapa de tensão: compressão (azul) → neutro → 10 % (amarelo) → ≥ 25 % (vermelho). */
export function strainColor(s: number, neutral: [number, number, number]): [number, number, number] {
  const lerp3 = (a: number[], b: number[], t: number): [number, number, number] => [
    a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
  ];
  const blue = [0.25, 0.45, 0.95], yellow = [1.0, 0.85, 0.2], red = [0.9, 0.1, 0.1];
  if (s < 0) return lerp3(neutral, blue, Math.min(1, -s / 0.15));
  if (s < 0.1) return lerp3(neutral, yellow, s / 0.1);
  return lerp3(yellow, red, Math.min(1, (s - 0.1) / 0.15));
}

/**
 * Mapeia pontos 2D do plano tangente de volta à superfície 3D original da pele, por interpolação
 * baricêntrica no triângulo (da folha aplanada) que os contém — fica exatamente sobre a malha suavizada.
 */
export class SheetLifter {
  private cell: number;
  private x0: number;
  private y0: number;
  private nx: number;
  private ny: number;
  private buckets: Map<number, number[]> = new Map();
  constructor(private sheet: Sheet2D, private pos3: Float32Array, cellMm = 3) {
    const p = sheet.pos;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
      y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]);
    }
    this.cell = cellMm;
    this.x0 = x0;
    this.y0 = y0;
    this.nx = Math.max(1, Math.ceil((x1 - x0) / cellMm) + 1);
    this.ny = Math.max(1, Math.ceil((y1 - y0) / cellMm) + 1);
    const T = sheet.tris;
    for (let t = 0; t < T.length; t += 3) {
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (let k = 0; k < 3; k++) {
        const v = T[t + k];
        a0 = Math.min(a0, p[2 * v]); a1 = Math.max(a1, p[2 * v]);
        b0 = Math.min(b0, p[2 * v + 1]); b1 = Math.max(b1, p[2 * v + 1]);
      }
      for (let cy = Math.floor((b0 - y0) / cellMm); cy <= Math.floor((b1 - y0) / cellMm); cy++)
        for (let cx = Math.floor((a0 - x0) / cellMm); cx <= Math.floor((a1 - x0) / cellMm); cx++) {
          const key = cx + this.nx * cy;
          (this.buckets.get(key) ?? this.buckets.set(key, []).get(key)!).push(t);
        }
    }
  }

  /** Ponto 3D na pele para (x, y); null se fora da zona. */
  lift(x: number, y: number): Vec3 | null {
    const cx = Math.floor((x - this.x0) / this.cell), cy = Math.floor((y - this.y0) / this.cell);
    if (cx < 0 || cy < 0 || cx >= this.nx || cy >= this.ny) return null;
    const p = this.sheet.pos, T = this.sheet.tris, P = this.pos3;
    for (const t of this.buckets.get(cx + this.nx * cy) ?? []) {
      const a = T[t], b = T[t + 1], c = T[t + 2];
      const ax = p[2 * a], ay = p[2 * a + 1], bx = p[2 * b], by = p[2 * b + 1], qx = p[2 * c], qy = p[2 * c + 1];
      const det = (by - qy) * (ax - qx) + (qx - bx) * (ay - qy);
      if (Math.abs(det) < 1e-12) continue;
      const l1 = ((by - qy) * (x - qx) + (qx - bx) * (y - qy)) / det;
      const l2 = ((qy - ay) * (x - qx) + (ax - qx) * (y - qy)) / det;
      const l3 = 1 - l1 - l2;
      if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
      return [
        l1 * P[3 * a] + l2 * P[3 * b] + l3 * P[3 * c],
        l1 * P[3 * a + 1] + l2 * P[3 * b + 1] + l3 * P[3 * c + 1],
        l1 * P[3 * a + 2] + l2 * P[3 * b + 2] + l3 * P[3 * c + 2],
      ];
    }
    return null;
  }
}
