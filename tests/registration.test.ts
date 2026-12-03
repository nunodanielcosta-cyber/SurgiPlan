import { describe, expect, it } from 'vitest';
import { applyRigid, cameraDLT, estimateTRE, project, refinePnP, rigidRegister, rodrigues, solveCamera, type CameraPose } from '../src/core/registration';
import type { Vec3 } from '../src/core/volume';

// marcos faciais típicos (mm, LPS)
const LM: Vec3[] = [[0, -95, 20], [0, -110, -10], [0, -90, -70], [-70, -10, -5], [70, -10, -5], [-35, -85, 10], [35, -85, 10], [0, -100, -40]];
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);

describe('registo rígido por pontos', () => {
  it('recupera rotação e translação, com FRE ≈ ruído', () => {
    const R = rodrigues([0.3, -0.5, 0.2]), t: Vec3 = [100, -20, 400];
    const dst = LM.map((p) => applyRigid(R, t, p).map((v) => v + rnd() * 1) as Vec3);
    const r = rigidRegister(LM, dst);
    for (let i = 0; i < 9; i++) expect(r.R[i]).toBeCloseTo(R[i], 1);
    expect(r.rms).toBeLessThan(1);
    const exact = rigidRegister(LM, LM.map((p) => applyRigid(R, t, p)));
    expect(exact.rms).toBeLessThan(1e-6);
    expect(estimateTRE(LM, [0, -20, -120], 1)).toBeGreaterThan(estimateTRE(LM, [0, -60, -10], 1));
  });
});

describe('pose da câmara', () => {
  const truth: CameraPose = { fx: 1100, fy: 1100, cx: 640, cy: 360, R: rodrigues([0.1, 0.4, -0.05]), t: [10, -5, 600], rms: 0 };
  // câmara a olhar para a face: rotação base (x LPS → x imagem, z LPS para cima → y imagem para baixo, −y LPS (anterior) → para a câmara)
  const base = [1, 0, 0, 0, 0, -1, 0, 1, 0] as const;
  const Rm = (a: readonly number[], b: readonly number[]) => [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j])) as CameraPose['R'];
  const pose = { ...truth, R: Rm(truth.R, base) };
  const img = LM.map((p) => project(pose, p));

  it('DLT recupera intrínsecos e pose com 8 pontos', () => {
    const d = cameraDLT(LM, img);
    expect(d.rms).toBeLessThan(1e-3);
    expect(d.fx).toBeCloseTo(1100, -1);
    expect(d.cx).toBeCloseTo(640, -1);
    expect(d.t[2]).toBeCloseTo(600, -1);
  });

  it('PnP (5 pontos, focal conhecida) a partir de um alinhamento manual grosseiro', () => {
    const init = { ...pose, R: Rm(rodrigues([0.15, -0.1, 0.1]), pose.R), t: [pose.t[0] + 30, pose.t[1] - 20, pose.t[2] + 80] as Vec3 };
    const r = refinePnP(LM.slice(0, 5), img.slice(0, 5), init);
    expect(r.rms).toBeLessThan(0.05);
    expect(r.t[2]).toBeCloseTo(600, 0);
    const s = solveCamera(LM, img.map(([u, v]) => [u + rnd(), v + rnd()] as [number, number]), init);
    expect(s.rms).toBeLessThan(1.5);
  });
});
