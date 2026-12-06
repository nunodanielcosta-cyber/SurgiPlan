import { describe, expect, it } from 'vitest';
import { cuttingGuide, planFibula } from '../src/core/fibula';
import { donorDrills, plateImplantCheck, segSegDist, toDonor } from '../src/core/fibulaPlate';
import { fibulaImplants } from '../src/core/fibulaImplants';
import { maxillaGuide } from '../src/core/maxillaGuide';
import { makePhantomWithStructures, PHANTOM_STRUCTURES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { LABEL_BONE } from '../src/core/labels';
import { posOf } from '../src/core/hnCommon';
import type { Diff } from '../src/core/edits';
import type { Vec3 } from '../src/core/volume';

describe('placa e implantes na fíbula', () => {
  it('distância entre segmentos', () => {
    expect(segSegDist([0, 0, 0], [10, 0, 0], [5, 3, -5], [5, 3, 5])).toBeCloseTo(3, 5);
    expect(segSegDist([0, 0, 0], [1, 0, 0], [3, 0, 0], [4, 0, 0])).toBeCloseTo(2, 5);
  });

  // arco horizontal (plano z = 0) com 3 segmentos
  const pts: Vec3[] = Array.from({ length: 9 }, (_, i) => {
    const t = -1 + i / 4;
    return [40 * t, -30 + 30 * t * t, 0];
  });
  const plan = planFibula(pts, { segments: 3, minSegment: 15, maxDev: 0 });
  const R = 7;
  const imp = fibulaImplants(plan.joints, R, () => null);
  const implants = imp.implants.map((i) => ({ p: i.p, axis: i.axis, diameter: i.diameter, length: i.length }));

  it('parafuso entre implantes não colide; parafuso no implante → encurtar/vazio', () => {
    // furo vestibular ao lado de um implante: parafuso horizontal à altura do implante
    const im = implants[0];
    const seg = plan.joints;
    const a = seg[0], b = seg[1];
    const along: Vec3 = [b[0] - a[0], b[1] - a[1], 0];
    const l = Math.hypot(along[0], along[1]);
    const out: Vec3 = [along[1] / l, -along[0] / l, 0]; // perpendicular horizontal
    const centre: Vec3 = [im.p[0], im.p[1], im.p[2] - R]; // eixo da fíbula sob o implante
    const hiHole: Vec3 = [centre[0] + out[0] * (R + 1.4), centre[1] + out[1] * (R + 1.4), centre[2] + 3];
    // 6 mm ao lado do implante, ao longo do segmento (entre implantes)
    const loHole: Vec3 = [centre[0] + out[0] * (R + 1.4) - (along[0] / l) * 6, centre[1] + out[1] * (R + 1.4) - (along[1] / l) * 6, centre[2]];
    const inDir: Vec3 = [-out[0], -out[1], 0];
    const r = plateImplantCheck([hiHole, loHole], [inDir, inDir], implants, plan.joints, R);
    expect(r.screws[0].status).not.toBe('ok');
    expect(r.screws[1].status).toBe('ok');
    expect(r.conflicts).toBe(1);
    expect(r.advice.join(' ')).toMatch(/Furo 1/);
  });

  it('implantes mapeados para a fíbula dadora, ao longo do guia', () => {
    const d = donorDrills(plan, implants);
    expect(d.length).toBe(implants.length);
    // x crescente com o segmento e dentro do comprimento
    for (const x of d) {
      expect(x.x).toBeGreaterThan(10);
      expect(x.x).toBeLessThan(10 + plan.totalLength);
      expect(x.rMm).toBeCloseTo(R, 0);
    }
    // cunhas horizontais → a crista (implantes) fica a ±90° da face do guia
    for (const x of d) expect(Math.abs(Math.abs(x.psiDeg) - 90)).toBeLessThan(20);
    // um ponto na própria direção de flexão da 1.ª junção → ψ = rotação da 1.ª cunha
    const a = plan.joints[0], b = plan.joints[1];
    const mid: Vec3 = [(a[0] + b[0]) / 2 + plan.bendDirs[0][0] * R, (a[1] + b[1]) / 2 + plan.bendDirs[0][1] * R, (a[2] + b[2]) / 2 + plan.bendDirs[0][2] * R];
    expect(Math.abs(toDonor(plan, mid).psiDeg - plan.wedgeRotations[0])).toBeLessThan(3);
  });

  it('guia com mangas de perfuração', () => {
    const drills = donorDrills(plan, implants).map((d) => ({ x: d.x, psiDeg: d.psiDeg }));
    const g0 = cuttingGuide(plan, { radius: R, voxel: 0.6 });
    const g1 = cuttingGuide(plan, { radius: R, voxel: 0.6, drills });
    expect(g1.drills.filter((d) => d.guided).length).toBe(drills.length);
    expect(g1.mesh.positions.length).toBeGreaterThan(g0.mesh.positions.length);
    // manga oca: nenhum vértice no canal da broca, junto ao córtex
    const d0 = drills[0];
    const ps = (d0.psiDeg * Math.PI) / 180;
    const u: Vec3 = [0, Math.cos(ps), Math.sin(ps)];
    let inChannel = 0;
    for (let i = 0; i < g1.mesh.positions.length; i += 3) {
      const q: Vec3 = [g1.mesh.positions[i] - d0.x, g1.mesh.positions[i + 1] - u[1] * (R + 3), g1.mesh.positions[i + 2] - u[2] * (R + 3)];
      const along = q[0] * 0 + q[1] * u[1] + q[2] * u[2];
      const rho = Math.hypot(q[0], q[1] - u[1] * along, q[2] - u[2] * along);
      if (Math.abs(along) < 1.5 && rho < 0.6) inChannel++;
    }
    expect(inChannel).toBe(0);
  });
});

describe('guia de corte da maxila e obturador', () => {
  const { volume: vol, structs } = makePhantomWithStructures(1.2);
  const seg = segment(vol, defaultSegParams(vol));
  const names = new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name]));
  it('maxilectomia baixa direita → guia à volta do corte e bolbo do obturador', () => {
    const labels = seg.labels.slice();
    const idx: number[] = [];
    for (let i = 0; i < labels.length; i++) {
      if (labels[i] !== LABEL_BONE) continue;
      const p = posOf(vol, i);
      if (p[0] > -38 && p[0] < -2 && p[1] < -40 && p[2] > -26 && p[2] < -4) idx.push(i);
    }
    // inclui o seio (ar/partes moles) dentro da caixa
    for (let i = 0; i < labels.length; i++) {
      if (labels[i] === LABEL_BONE || labels[i] === 0) continue;
      const p = posOf(vol, i);
      if (p[0] > -34 && p[0] < -6 && p[1] < -44 && p[1] > -80 && p[2] > -22 && p[2] < -8) idx.push(i);
    }
    const before = Uint8Array.from(idx.map((i) => labels[i]));
    for (const i of idx) labels[i] = 3;
    const diff: Diff = { indices: Int32Array.from(idx), before, after: new Uint8Array(idx.length).fill(3) };
    const r = maxillaGuide({ vol, labels, structs, names, midX: 0 }, [diff]);
    expect(r.guide.length).toBeGreaterThan(200);
    expect(r.cutCm2).toBeGreaterThan(1);
    expect(r.obturatorMl).toBeGreaterThan(1);
    expect(r.screws.length).toBeGreaterThanOrEqual(2);
    // a guia não cobre a zona ressecada e fica perto do corte (≤ 10 mm)
    const rm = new Set(idx);
    expect(r.guide.some((i) => rm.has(i))).toBe(false);
    // guia sobretudo do lado direito (o corte é à direita)
    const right = r.guide.filter((i) => posOf(vol, i)[0] < 4).length;
    expect(right / r.guide.length).toBeGreaterThan(0.8);
  });
  it('sem ressecção óssea → erro', () => {
    expect(() => maxillaGuide({ vol, labels: seg.labels, structs, names, midX: 0 }, [])).toThrow(/não removem osso/);
  });
});
