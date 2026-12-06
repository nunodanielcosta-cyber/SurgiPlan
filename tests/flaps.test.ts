import { describe, expect, it } from 'vitest';
import { designFlap, extractPatch, simulateFlap2D, tangentFrame, type FlapParams, type Sheet2D } from '../src/core/flaps';
import { makePhantom } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { meshBody } from '../src/core/meshing';

/** Folha plana triangulada (passo h), bordo exterior fixo. */
function flatSheet(half: number, h: number): Sheet2D {
  const n = Math.round((2 * half) / h) + 1;
  const pos = new Float64Array(2 * n * n);
  const fixed = new Uint8Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = -half + i * h, y = -half + j * h;
      pos[2 * (i + n * j)] = x;
      pos[2 * (i + n * j) + 1] = y;
      if (Math.hypot(x, y) > half * 0.85) fixed[i + n * j] = 1;
    }
  const tris: number[] = [];
  for (let j = 0; j < n - 1; j++)
    for (let i = 0; i < n - 1; i++) {
      const a = i + n * j, b = a + 1, c = a + n, d = c + 1;
      tris.push(a, b, d, a, d, c);
    }
  return { pos, tris: Uint32Array.from(tris), fixed };
}

const run = (p: FlapParams) => simulateFlap2D(flatSheet(90, 1.5), designFlap(p), 200);

describe('retalhos locais (folha plana)', () => {
  it('avanço: fecha o defeito e um retalho mais longo reduz a tensão', () => {
    const short = run({ type: 'advancement', radius: 8, ratio: 1 });
    const long = run({ type: 'advancement', radius: 8, ratio: 3 });
    expect(short.metrics.closedPct).toBeGreaterThan(70);
    expect(long.metrics.closedPct).toBeGreaterThan(70);
    expect(short.metrics.p95StrainPct).toBeGreaterThan(long.metrics.p95StrainPct);
    expect(short.metrics.sutureStrainPct).toBeGreaterThan(long.metrics.sutureStrainPct);
    expect(long.metrics.defectAreaCm2).toBeCloseTo(2.56, 2);
  });

  it('rotação: fecha o defeito triangular com tensão de sutura moderada', () => {
    for (const ratio of [2.5, 3.5]) {
      const r = run({ type: 'rotation', radius: 8, ratio });
      expect(r.metrics.sutures).toBeGreaterThan(10);
      expect(r.metrics.closedPct).toBeGreaterThan(85);
      expect(r.metrics.sutureStrainPct).toBeLessThan(15);
    }
  });

  it('romboide (Limberg): o retalho cobre o defeito', () => {
    const r = run({ type: 'rhomboid', radius: 8, ratio: 1 });
    expect(r.metrics.flapAreaCm2).toBeCloseTo(r.metrics.defectAreaCm2, 3);
    expect(r.metrics.closedPct).toBeGreaterThan(60);
    // nenhum vértice do retalho fica sobre a sua posição original (foi transposto)
    let moved = 0, total = 0;
    const s = flatSheet(90, 1.5);
    for (let i = 0; i < r.inFlap.length; i++)
      if (r.inFlap[i]) {
        total++;
        if (Math.hypot(r.pos[2 * i] - s.pos[2 * i], r.pos[2 * i + 1] - s.pos[2 * i + 1]) > 3) moved++;
      }
    expect(moved / total).toBeGreaterThan(0.8);
  });
});

describe('retalhos na pele do fantoma', () => {
  it('extrai a zona de pele à volta de um ponto da bochecha e simula', () => {
    const vol = makePhantom(2.0);
    const seg = segment(vol, defaultSegParams(vol));
    const { mesh } = meshBody(seg.labels, vol.dims, vol.spacing, vol.origin, 1);
    // ponto da face esquerda (bochecha)
    let best = 0, bd = Infinity;
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      const d = Math.hypot(mesh.positions[3 * v] - 55, mesh.positions[3 * v + 1] + 60, mesh.positions[3 * v + 2] - 0);
      if (d < bd) { bd = d; best = v; }
    }
    const o: [number, number, number] = [mesh.positions[3 * best], mesh.positions[3 * best + 1], mesh.positions[3 * best + 2]];
    const nrm: [number, number, number] = [mesh.normals[3 * best], mesh.normals[3 * best + 1], mesh.normals[3 * best + 2]];
    const f = tangentFrame(o, nrm, 0);
    const patch = extractPatch(mesh, f, 60);
    expect(patch.vertexIds.length).toBeGreaterThan(300);
    const r = simulateFlap2D(patch.sheet, designFlap({ type: 'rhomboid', radius: 7, ratio: 1 }), 150);
    expect(r.metrics.sutures).toBeGreaterThan(3);
    expect(Number.isFinite(r.metrics.p95StrainPct)).toBe(true);
  });
});

describe('modelo de pele (não linear, RSTL, descolamento)', () => {
  const sheet = () => flatSheet(70, 1.5);
  const prim = (ratio: number) => designFlap({ type: 'primary', radius: 8, ratio });
  it('encerramento direto fusiforme 3:1 fecha a ferida', () => {
    const r = simulateFlap2D(sheet(), prim(3), 250, { nonlinear: true });
    expect(r.metrics.sutures).toBeGreaterThan(10);
    expect(r.metrics.closedPct).toBeGreaterThan(80);
    expect(r.metrics.defectAreaCm2).toBeGreaterThan(1);
  });
  it('elipse curta (2:1) faz mais pregas nas extremidades do que 4:1', () => {
    const a = simulateFlap2D(sheet(), designFlap({ type: 'primary', radius: 8, ratio: 2 }), 250, { nonlinear: true });
    const b = simulateFlap2D(sheet(), designFlap({ type: 'primary', radius: 6, ratio: 4 }), 250, { nonlinear: true });
    expect(a.metrics.dogEarCm2).toBeGreaterThan(b.metrics.dogEarCm2);
  });
  it('cicatriz ao longo das RSTL → menos tensão do que perpendicular', () => {
    const along = simulateFlap2D(sheet(), prim(3), 250, { nonlinear: true, rstlDeg: 0, anisotropy: 1.6 });
    const across = simulateFlap2D(sheet(), prim(3), 250, { nonlinear: true, rstlDeg: 90, anisotropy: 1.6 });
    expect(along.metrics.sutureTensionIdx).toBeLessThan(across.metrics.sutureTensionIdx);
  });
  it('mais descolamento → menos estiramento junto às suturas', () => {
    const tight = simulateFlap2D(sheet(), prim(3), 250, { nonlinear: true, undermineMm: 6, tether: 0.15 });
    const wide = simulateFlap2D(sheet(), prim(3), 250, { nonlinear: true, undermineMm: 45, tether: 0.15 });
    expect(wide.metrics.sutureStrainPct).toBeLessThan(tight.metrics.sutureStrainPct);
  });
  it('sem modelo o comportamento antigo mantém-se', () => {
    const a = simulateFlap2D(sheet(), designFlap({ type: 'rhomboid', radius: 8, ratio: 2 }), 200);
    expect(a.metrics.sutureTensionIdx).toBeGreaterThanOrEqual(0);
    expect(a.metrics.closedPct).toBeGreaterThan(60);
  });
});

describe('bilobado, V-Y e nasogeniano', () => {
  const sheet = () => flatSheet(80, 1.5);
  for (const [type, ratio] of [['bilobed', 2], ['vy', 2], ['nasolabial', 2]] as const) {
    it(`${type}: cobre o defeito e fecha a zona dadora`, () => {
      const d = designFlap({ type, radius: 7, ratio });
      const r = simulateFlap2D(sheet(), d, 260, { nonlinear: true });
      console.log(type, JSON.stringify(r.metrics));
      expect(r.metrics.sutures).toBeGreaterThan(15);
      expect(r.metrics.closedPct).toBeGreaterThan(60);
      expect(r.metrics.flapAreaCm2).toBeGreaterThan(0.5);
      expect(r.metrics.p95StrainPct).toBeLessThan(120);
    });
  }
  it('V-Y: as suturas incluem o fecho em Y do vértice', () => {
    const d = designFlap({ type: 'vy', radius: 7, ratio: 2 });
    expect(d.mirrors?.length).toBe(1);
  });
});
