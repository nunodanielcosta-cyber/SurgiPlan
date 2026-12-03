import { describe, expect, it } from 'vitest';
import { makePhantom } from '../src/core/phantom';
import { initialParams, paramsToTransform, registerRigid, resampleToGrid, segmentMetabolic, suvFactor, transformPoint, volumeCenter, dicomTimeToSec, type RigidParams } from '../src/core/fusion';
import { doseStats, doseToGrid, parseRTDose, sampleDose } from '../src/core/rtdose';
import { writeDicomFile, type Item } from '../src/core/dicomExport';
import type { Volume, Vec3 } from '../src/core/volume';

/** "RM" sintética: o fantoma visto com outro contraste, outra grelha e outra posição. */
function fakeMR(ct: Volume, truth: RigidParams): Volume {
  const T = paramsToTransform(truth, volumeCenter(ct));
  // inversa: y → x = Rᵀ(y − c − t) + c
  const R = T.R, c = T.c, t = T.t;
  const sp = 2.4;
  const dims: [number, number, number] = [Math.round((ct.dims[0] * ct.spacing[0]) / sp), Math.round((ct.dims[1] * ct.spacing[1]) / sp), Math.round((ct.dims[2] * ct.spacing[2]) / sp)];
  const origin: Vec3 = [ct.origin[0] + 6, ct.origin[1] - 4, ct.origin[2] + 3];
  const data = new Float32Array(dims[0] * dims[1] * dims[2]);
  const ctS = { ...ct };
  let q = 0, seed = 7;
  for (let k = 0; k < dims[2]; k++)
    for (let j = 0; j < dims[1]; j++)
      for (let i = 0; i < dims[0]; i++, q++) {
        const y: Vec3 = [origin[0] + i * sp, origin[1] + j * sp, origin[2] + k * sp];
        const d = [y[0] - c[0] - t[0], y[1] - c[1] - t[1], y[2] - c[2] - t[2]];
        const x: Vec3 = [R[0] * d[0] + R[3] * d[1] + R[6] * d[2] + c[0], R[1] * d[0] + R[4] * d[1] + R[7] * d[2] + c[1], R[2] * d[0] + R[5] * d[1] + R[8] * d[2] + c[2]];
        const ii = Math.round((x[0] - ctS.origin[0]) / ctS.spacing[0]), jj = Math.round((x[1] - ctS.origin[1]) / ctS.spacing[1]), kk = Math.round((x[2] - ctS.origin[2]) / ctS.spacing[2]);
        let hu = -1000;
        if (ii >= 0 && jj >= 0 && kk >= 0 && ii < ct.dims[0] && jj < ct.dims[1] && kk < ct.dims[2]) hu = ct.data[ii + ct.dims[0] * (jj + ct.dims[1] * kk)];
        // contraste tipo T1: gordura clara, músculo intermédio, osso cortical e ar escuros
        const v = hu < -500 ? 20 : hu < -30 ? 900 : hu < 200 ? 450 : 80;
        seed = (seed * 16807) % 2147483647;
        data[q] = v + ((seed / 2147483647) - 0.5) * 60;
      }
  return { dims, spacing: [sp, sp, sp], origin, data, modality: 'MR', description: 'RM sintética' };
}

describe('fusão', () => {
  const ct = makePhantom(2);
  it('transformação e reamostragem: identidade reproduz a imagem', () => {
    const T = paramsToTransform([0, 0, 0, 0, 0, 0], volumeCenter(ct));
    const r = resampleToGrid(ct, ct, T);
    let diff = 0;
    for (let i = 0; i < r.length; i += 97) diff = Math.max(diff, Math.abs(r[i] - ct.data[i]));
    expect(diff).toBeLessThan(1e-3);
    const T2 = paramsToTransform([0, 0, 90, 0, 0, 0], [0, 0, 0]);
    const p = transformPoint(T2, [10, 0, 0]);
    expect(p[1]).toBeCloseTo(10, 5);
  });

  it('registo multimodal (RM sintética rodada 6°/−4°/5° e deslocada 9/−7/12 mm)', () => {
    const truth: RigidParams = [6, -4, 5, 9, -7, 12];
    const mr = fakeMR(ct, truth);
    const init = initialParams(ct, mr, false);
    const r = registerRigid(ct, mr, init);
    expect(r.nmi).toBeGreaterThan(r.nmiStart);
    // erro em pontos da cabeça (TRE) < 2 mm
    const Tt = paramsToTransform(truth, volumeCenter(ct)), Tr = paramsToTransform(r.params, volumeCenter(ct));
    let worst = 0;
    for (const p of [[0, -80, 0], [60, 0, -40], [-60, 20, 40], [0, 0, -120]] as Vec3[]) {
      const a = transformPoint(Tt, p), b = transformPoint(Tr, p);
      worst = Math.max(worst, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
    }
    expect(worst).toBeLessThan(2);
  }, 120000);
});

describe('PET', () => {
  it('fator SUV com correção do decaimento', () => {
    const f = suvFactor({ units: 'BQML', weightKg: 70, injectedBq: 370e6, halfLifeS: 6586.2, injectionTime: dicomTimeToSec('100000'), seriesTime: dicomTimeToSec('110000.00'), decayCorrection: 'START' })!;
    // dose decaída 60 min: 370 MBq · 2^(−3600/6586) ≈ 253 MBq → SUV = C · 70000 / 2.53e8
    expect(f).toBeCloseTo(70000 / (370e6 * Math.pow(2, -3600 / 6586.2)), 10);
    expect(suvFactor({ units: 'CNTS', weightKg: 70, injectedBq: 1, halfLifeS: 1, injectionTime: 0, seriesTime: 1, decayCorrection: '' })).toBeNull();
  });

  it('volume metabólico a 41 % do SUVmax', () => {
    const dims: [number, number, number] = [40, 40, 40];
    const suv = new Float32Array(64000).fill(1);
    // lesão esférica r = 6 mm com SUV 10, núcleo 12
    for (let k = 0; k < 40; k++) for (let j = 0; j < 40; j++) for (let i = 0; i < 40; i++) {
      const r = Math.hypot(i - 20, j - 20, k - 20);
      if (r <= 6) suv[i + 40 * (j + 40 * k)] = r <= 2 ? 12 : 10;
    }
    const r = segmentMetabolic({ dims, spacing: [1, 1, 1], origin: [0, 0, 0] }, suv, [22, 20, 20], { mode: 'percent', value: 41, radiusMm: 30 })!;
    expect(r.suvMax).toBe(12);
    expect(r.mtvCm3).toBeCloseTo((4 / 3) * Math.PI * 216 / 1000, 1);
    expect(r.tlg).toBeGreaterThan(r.mtvCm3 * 9);
  });
});

describe('RTDOSE', () => {
  function makeDose(): Uint8Array {
    // grelha 20×16 colunas×linhas, 10 planos de 3 mm, 2,5 mm; dose = 0,5·(c + r) + plano (Gy), escala 0,001
    const rows = 16, cols = 20, frames = 10;
    const px = new Uint32Array(rows * cols * frames);
    for (let f = 0; f < frames; f++) for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) px[c + cols * (r + rows * f)] = Math.round((0.5 * (c + r) + f) * 1000);
    const ds: Item = [
      [0x00080016, 'UI', '1.2.840.10008.5.1.4.1.1.481.2'], [0x00080018, 'UI', '1.2.3.4.5'], [0x00080060, 'CS', 'RTDOSE'],
      [0x00200052, 'UI', '9.8.7'], [0x0020000d, 'UI', '1.2.3'],
      [0x00200032, 'DS', [-25, -20, -30]], [0x00200037, 'DS', [1, 0, 0, 0, 1, 0]],
      [0x00280002, 'US', 1], [0x00280004, 'CS', 'MONOCHROME2'], [0x00280008, 'IS', String(frames)],
      [0x00280010, 'US', rows], [0x00280011, 'US', cols], [0x00280030, 'DS', [2.5, 2.5]],
      [0x00280100, 'US', 32], [0x00280101, 'US', 32], [0x00280102, 'US', 31], [0x00280103, 'US', 0],
      [0x30040002, 'CS', 'GY'], [0x30040004, 'CS', 'PHYSICAL'], [0x3004000a, 'CS', 'PLAN'],
      [0x3004000c, 'DS', Array.from({ length: frames }, (_, f) => f * 3)], [0x3004000e, 'DS', 0.001],
      [0x7fe00010, 'OW', new Uint8Array(px.buffer)],
    ];
    return writeDicomFile('1.2.840.10008.5.1.4.1.1.481.2', '1.2.3.4.5', ds);
  }

  it('lê, interpola, reamostra e calcula DVH', () => {
    const b = makeDose();
    const d = parseRTDose(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
    expect(d.frames).toBe(10);
    expect(d.maxDose).toBeCloseTo(0.5 * (19 + 15) + 9, 3);
    // ponto em (c=4, r=6, f=2) → x = −25 + 4·2,5, y = −20 + 6·2,5, z = −30 + 6
    expect(sampleDose(d, [-15, -5, -24])).toBeCloseTo(0.5 * 10 + 2, 3);
    // a meio caminho entre planos 2 e 3
    expect(sampleDose(d, [-15, -5, -22.5])).toBeCloseTo(7.5, 3);
    expect(sampleDose(d, [500, 0, 0])).toBe(0);
    const grid = { dims: [10, 10, 5] as [number, number, number], spacing: [2, 2, 2] as Vec3, origin: [-20, -15, -28] as Vec3 };
    const g = doseToGrid(d, grid);
    expect(g[0]).toBeCloseTo(sampleDose(d, [-20, -15, -28]), 5);
    const structs = new Uint8Array(500).fill(1);
    const st = doseStats(g, structs, 1, 'X', 8)!;
    expect(st.dmax).toBeGreaterThan(st.dmean);
    expect(st.dvh.pct[0]).toBe(100);
    expect(st.v[60]).toBe(0);
  });
});
