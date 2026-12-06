import { describe, expect, it } from 'vitest';
import { fitMidPlane, mirrorTemplate, reflect } from '../src/core/symmetry';
import { archFromMask, panoramic, panoToWorld, worldToPano } from '../src/core/panoramic';
import { checkImplant, drillGuideMesh, implantMesh, tiltAxis, type Implant } from '../src/core/implant';
import { comparePostop, deviationStats, implantDeviation } from '../src/core/postop';
import { compareRows, planMetrics } from '../src/core/planCompare';
import { matchTarget, parseCommand } from '../src/core/voice';
import { LABEL_BONE, LABEL_NONE, LABEL_SOFT } from '../src/core/labels';
import type { EditContext } from '../src/core/edits';
import type { Dims, Vec3, Volume } from '../src/core/volume';

const grid = (dims: Dims, sp: number, origin: Vec3) => ({ dims, spacing: [sp, sp, sp] as Vec3, origin, n: dims[0] * dims[1] * dims[2] });
const world = (g: ReturnType<typeof grid>, id: number): Vec3 => {
  const [nx, ny] = g.dims;
  return [g.origin[0] + (id % nx) * g.spacing[0], g.origin[1] + (Math.floor(id / nx) % ny) * g.spacing[1], g.origin[2] + Math.floor(id / (nx * ny)) * g.spacing[2]];
};

describe('simetria / molde em espelho', () => {
  // dois "malares" simétricos em relação a x = 3 mm, mais um corpo central
  const g = grid([80, 50, 40], 1, [-40, -25, -20]);
  const mask = new Uint8Array(g.n);
  const shape = (p: Vec3) => {
    const x = p[0] - 3;
    const lobe = (Math.abs(x) - 22) ** 2 / 64 + (p[1] - 4) ** 2 / 100 + (p[2] - 5) ** 2 / 36 <= 1;
    const body = x * x / 100 + p[1] * p[1] / 225 + p[2] * p[2] / 196 <= 1;
    const ridge = Math.abs(x) < 4 && p[1] < -10 && p[1] > -18 && Math.abs(p[2]) < 12;
    return lobe || body || ridge;
  };
  for (let id = 0; id < g.n; id++) if (shape(world(g, id))) mask[id] = 1;

  it('encontra o plano médio deslocado', () => {
    const fit = fitMidPlane(mask, g.dims, g.spacing, g.origin);
    expect(Math.abs(fit.midX - 3)).toBeLessThan(1.2);
    expect(fit.residualMm).toBeLessThan(0.8);
    expect(Math.abs(fit.yawDeg)).toBeLessThan(3);
  });

  it('molde = parte em falta do lado do defeito', () => {
    const fit = fitMidPlane(mask, g.dims, g.spacing, g.origin);
    const cur = mask.slice();
    // defeito: remove metade do lobo direito (x < 3)
    let removed = 0;
    for (let id = 0; id < g.n; id++) {
      const p = world(g, id);
      if (cur[id] && p[0] < -12 && p[2] > 3) {
        cur[id] = 0;
        removed++;
      }
    }
    const r = mirrorTemplate(cur, cur, g.dims, g.spacing, g.origin, fit.plane, [-19, 4, 5], 14);
    expect(r.missing.length).toBeGreaterThan(removed * 0.6);
    expect(r.missing.length).toBeLessThan(removed * 1.4);
    expect(r.overlapPct).toBeLessThan(80);
    const q = reflect(fit.plane, [-19, 4, 5]);
    expect(q[0]).toBeGreaterThan(20);
  });
});

describe('panorâmica da mandíbula', () => {
  const g = grid([110, 90, 40], 1, [-55, -85, -60]);
  const vol: Volume = { dims: g.dims, spacing: g.spacing, origin: g.origin, data: new Float32Array(g.n).fill(-1000), modality: 'CT', description: '' };
  const mask = new Uint8Array(g.n);
  for (let id = 0; id < g.n; id++) {
    const p = world(g, id);
    // U: y = -80 + 0.028 x², espessura 8 mm, altura 25 mm
    const yc = -78 + 0.028 * p[0] * p[0];
    if (Math.abs(p[0]) <= 46 && Math.abs(p[1] - yc) <= 4 && p[2] >= -50 && p[2] <= -25) {
      mask[id] = 1;
      vol.data[id] = 1200;
    }
  }
  it('arcada automática segue o U, da direita para a esquerda', () => {
    const a = archFromMask(mask, g.dims, g.spacing, g.origin)!;
    expect(a).not.toBeNull();
    expect(a.pts[0][0]).toBeLessThan(a.pts.at(-1)![0]);
    for (const p of a.pts) expect(Math.abs(p[1] - (-78 + 0.028 * p[0] * p[0]))).toBeLessThan(4);
  });
  it('a panorâmica mostra o osso e converte coordenadas', () => {
    const a = archFromMask(mask, g.dims, g.spacing, g.origin)!;
    const pano = panoramic(vol, a, { thickness: 6, offset: 0, step: 0.5, mode: 'mean' });
    expect(pano.width).toBeGreaterThan(150);
    const mid = Math.round(pano.width / 2), v = Math.round((pano.zMax - -37) / pano.step);
    expect(pano.data[mid + pano.width * v]).toBeGreaterThan(800);
    const w = panoToWorld(pano, mid, v);
    const back = worldToPano(pano, w);
    expect(Math.abs(back.u - mid)).toBeLessThanOrEqual(1);
    expect(Math.abs(back.v - v)).toBeLessThan(0.01);
  });
});

describe('implantes', () => {
  const g = grid([40, 30, 40], 0.5, [-10, -7.5, -15]);
  const labels = new Uint8Array(g.n);
  // bloco ósseo: |x| ≤ 6, |y| ≤ 4, z ≤ 0 (crista em z = 0)
  for (let id = 0; id < g.n; id++) {
    const p = world(g, id);
    labels[id] = Math.abs(p[0]) <= 6 && Math.abs(p[1]) <= 4 && p[2] <= 0 && p[2] >= -14 ? LABEL_BONE : LABEL_SOFT;
  }
  const ctx: EditContext = { labels, depth: new Uint16Array(g.n), dims: g.dims, spacing: g.spacing, origin: g.origin };
  const im: Implant = { p: [0, 0, 0], axis: [0, 0, -1], diameter: 4, length: 10 };
  it('implante central: todo em osso, parede ≈ 2 mm', () => {
    const c = checkImplant(ctx, im, []);
    expect(c.boneFraction).toBeGreaterThan(95);
    expect(c.minWallMm).toBeGreaterThan(1.4);
    expect(c.minWallMm).toBeLessThan(2.6);
    expect(c.status).not.toBe('bad');
  });
  it('implante inclinado sai do osso → alerta', () => {
    const t = { ...im, axis: tiltAxis(im.axis, 35, 0) };
    const c = checkImplant(ctx, t, []);
    expect(c.status).not.toBe('ok');
    expect(c.notes.length).toBeGreaterThan(0);
  });
  it('distância entre implantes e malhas', () => {
    const b: Implant = { ...im, p: [4.5, 0, 0] };
    expect(checkImplant(ctx, im, [im, b]).nearestImplantMm).toBeLessThan(1);
    expect(implantMesh(im).indices.length).toBeGreaterThan(100);
    const bone = new Uint8Array(g.n);
    for (let i = 0; i < g.n; i++) bone[i] = labels[i] === LABEL_BONE ? 1 : 0;
    const guide = drillGuideMesh(ctx, bone, [im], { h: 0.5, support: 5 });
    expect(guide.indices.length).toBeGreaterThan(100);
  });
});

describe('comparação com a TAC pós-operatória', () => {
  const g = grid([50, 50, 50], 1, [-25, -25, -25]);
  const labels = new Uint8Array(g.n);
  const post = new Float32Array(g.n).fill(0);
  for (let id = 0; id < g.n; id++) {
    const p = world(g, id);
    if (p[0] ** 2 + p[1] ** 2 + p[2] ** 2 <= 144) labels[id] = LABEL_BONE;
    // osso real deslocado 2 mm em x
    if ((p[0] - 2) ** 2 + p[1] ** 2 + p[2] ** 2 <= 144) post[id] = 1000;
  }
  it('mede o desvio de 2 mm', () => {
    const r = comparePostop({ labels, dims: g.dims, spacing: g.spacing, origin: g.origin, post, edited: [] }, { boneHU: 250, metalHU: 2500, marginMm: 8 });
    expect(r.overall.n).toBeGreaterThan(100);
    expect(r.overall.max).toBeGreaterThan(1.4);
    expect(r.overall.max).toBeLessThan(2.8);
    expect(r.overall.meanAbs).toBeGreaterThan(0.6);
    expect(r.dice).toBeGreaterThan(0.7);
    expect(r.mesh.colors.length).toBe(r.mesh.positions.length);
  });
  it('sem desvio quando é igual', () => {
    const same = new Float32Array(g.n);
    for (let i = 0; i < g.n; i++) same[i] = labels[i] ? 1000 : 0;
    const r = comparePostop({ labels, dims: g.dims, spacing: g.spacing, origin: g.origin, post: same, edited: [] }, { boneHU: 250, metalHU: 2500, marginMm: 8 });
    expect(r.overall.meanAbs).toBeLessThan(0.35);
    expect(r.dice).toBeGreaterThan(0.99);
  });
  it('desvio de um implante', () => {
    const p2 = new Float32Array(g.n);
    for (let id = 0; id < g.n; id++) {
      const p = world(g, id);
      // implante real: deslocado 1 mm em y, eixo −z, de z=0 a z=−10
      if (Math.hypot(p[0], p[1] - 1) <= 2 && p[2] <= 0 && p[2] >= -10) p2[id] = 3000;
    }
    const d = implantDeviation(p2, g.dims, g.spacing, g.origin, { p: [0, 0, 0], axis: [0, 0, -1], length: 10 }, 2500)!;
    expect(d).not.toBeNull();
    expect(d.entryMm).toBeGreaterThan(0.5);
    expect(d.entryMm).toBeLessThan(1.8);
    expect(d.angleDeg).toBeLessThan(5);
  });
  it('estatísticas', () => {
    const s = deviationStats([1, -1, 2, 0]);
    expect(s.meanAbs).toBe(1);
    expect(s.within1).toBe(75);
  });
});

describe('comparar planos A/B', () => {
  it('volumes removidos e estruturas atingidas', () => {
    const structs = new Uint8Array(10);
    structs[2] = 7;
    const d = { indices: Int32Array.from([1, 2, 3]), before: Uint8Array.from([LABEL_BONE, LABEL_SOFT, LABEL_SOFT]), after: Uint8Array.from([LABEL_NONE, LABEL_NONE, LABEL_SOFT]) };
    const A = planMetrics('A', [d], ['x'], 1000, structs, new Map([[7, { name: 'Carótida', critical: true }]]));
    expect(A.removed.total).toBe(2);
    expect(A.removed.bone).toBe(1);
    expect(A.structsHit[0].name).toBe('Carótida');
    const B = planMetrics('B', [], [], 1000, structs, new Map());
    const rows = compareRows(A, B);
    expect(rows.find((r) => r.label.startsWith('Tecido removido'))!.better).toBe('b');
    expect(rows.find((r) => r.label.startsWith('Estruturas críticas'))!.better).toBe('b');
  });
});

describe('comandos de voz', () => {
  it('reconhece frases em português e inglês', () => {
    expect(parseCommand('Seguinte')).toEqual({ cmd: 'next' });
    expect(parseCommand('passo anterior')).toEqual({ cmd: 'prev' });
    expect(parseCommand('vista anterior')).toEqual({ cmd: 'view', view: 'anterior' });
    expect(parseCommand('rodar para a esquerda')).toEqual({ cmd: 'rotate', dir: 'left' });
    expect(parseCommand('rodar para cima')).toEqual({ cmd: 'rotate', dir: 'up' });
    expect(parseCommand('aproximar')).toEqual({ cmd: 'zoom', dir: 'in' });
    expect(parseCommand('esconder a pele')).toEqual({ cmd: 'show', target: 'pele', on: false });
    expect(parseCommand('mostrar carótida')).toEqual({ cmd: 'show', target: 'carotida', on: true });
    expect(parseCommand('next step')).toEqual({ cmd: 'next' });
    expect(parseCommand('zoom out')).toEqual({ cmd: 'zoom', dir: 'out' });
    expect(parseCommand('lateral direita')).toEqual({ cmd: 'view', view: 'lateral-d' });
    expect(parseCommand('bom dia')).toBeNull();
  });
  it('encontra a estrutura dita', () => {
    const names = ['Pele', 'Osso', 'Via aérea / seios', 'Carótida comum dta.', 'Músculo / partes moles'];
    expect(matchTarget('carotida', names)).toBe(3);
    expect(matchTarget('osso', names)).toBe(1);
    expect(matchTarget('bone', names)).toBe(1);
    expect(matchTarget('musculo', names)).toBe(4);
  });
});
