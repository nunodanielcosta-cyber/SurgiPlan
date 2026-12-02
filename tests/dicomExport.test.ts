import { describe, expect, it } from 'vitest';
import * as dp from 'dicom-parser';
import { buildRTSTRUCT, buildSEG, hexToDicomLab, marchingSquares, type ExportContext } from '../src/core/dicomExport';
import type { Volume } from '../src/core/volume';

const dicomParser: typeof dp = ((dp as any).default ?? dp) as typeof dp;

function makeCtx(withRefs: boolean): ExportContext {
  const dims: [number, number, number] = [40, 30, 20];
  const n = dims[0] * dims[1] * dims[2];
  const volume: Volume = { dims, spacing: [1, 1, 2], origin: [-20, -15, -100], data: new Float32Array(n), modality: 'CT' } as Volume;
  const structs = new Uint8Array(n);
  // esfera (id 3) raio 8 mm centrada; cubo (id 7)
  for (let k = 0; k < dims[2]; k++)
    for (let j = 0; j < dims[1]; j++)
      for (let i = 0; i < dims[0]; i++) {
        const x = -20 + i, y = -15 + j, z = -100 + 2 * k;
        const q = i + dims[0] * (j + dims[1] * k);
        if (x * x + y * y + (z + 80) ** 2 <= 64) structs[q] = 3;
        else if (i >= 2 && i < 6 && j >= 2 && j < 6 && k >= 2 && k < 4) structs[q] = 7;
      }
  return {
    volume, structs,
    structures: [{ id: 3, name: 'Tumor', color: '#9c27b0', rtType: 'GTV' }, { id: 7, name: 'Mandíbula', color: '#f5f0dc' }],
    refs: withRefs
      ? {
          seriesUID: '1.2.3.4', modality: 'CT',
          study: { studyUID: '1.2.3', frameOfReferenceUID: '1.2.3.9', patientName: 'Teste^Doente', patientID: 'P123', patientBirthDate: '19600101', patientSex: 'M', studyDate: '20260101', studyTime: '101010', studyID: '1', accessionNumber: 'A1', referringPhysician: '', studyDescription: 'TC pescoço' },
          instances: Array.from({ length: 20 }, (_, k) => ({ sopClassUID: '1.2.840.10008.5.1.4.1.1.2', sopInstanceUID: `1.2.3.4.${k + 1}`, z: -100 + 2 * k })),
        }
      : null,
  };
}

describe('exportação DICOM', () => {
  it('marching squares: um quadrado de 4×4 dá um contorno com área 16', () => {
    const m = new Uint8Array(10 * 10);
    for (let y = 3; y < 7; y++) for (let x = 3; x < 7; x++) m[x + 10 * y] = 1;
    m[0] = 1; // pixel isolado
    const loops = marchingSquares(m, 10, 10);
    expect(loops.length).toBe(2);
    const area = (p: [number, number][]) => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;
    const big = loops.find((l) => area(l) > 5)!;
    // contorno pelos meios das arestas: área = 16 − 4·(1/2·½·½) = 15,5
    expect(area(big)).toBeCloseTo(15.5, 5);
  });

  it('SEG: lê-se de volta com os frames e os bits certos e mantém o estudo', () => {
    const ctx = makeCtx(true);
    const seg = buildSEG(ctx);
    const ds = dicomParser.parseDicom(seg.bytes);
    expect(ds.string('x00080016')).toBe('1.2.840.10008.5.1.4.1.1.66.4');
    expect(ds.string('x0020000d')).toBe('1.2.3');
    expect(ds.string('x00200052')).toBe('1.2.3.9');
    expect(ds.string('x00100020')).toBe('P123');
    expect(ds.elements.x00620002.items!.length).toBe(2);
    const nf = ds.intString('x00280008')!;
    expect(nf).toBe(seg.frames);
    // frames da esfera: |z+80| ≤ 8 → k de 6 a 14 (9 cortes) + cubo 2 cortes
    expect(nf).toBe(9 + 2);
    const per = ds.elements.x52009230.items!;
    expect(per.length).toBe(nf);
    // conta os bits: igual ao número de voxels das estruturas
    const px = ds.elements.x7fe00010;
    let bits = 0;
    for (let i = 0; i < px.length; i++) { let b = seg.bytes[px.dataOffset + i]; while (b) { bits += b & 1; b >>= 1; } }
    let vox = 0;
    for (const s of ctx.structs) if (s) vox++;
    expect(bits).toBe(vox);
    expect(hexToDicomLab('#ffffff')[0]).toBeGreaterThan(65000);
  });

  it('RTSTRUCT: ROIs, contornos nos cortes originais e referências às imagens', () => {
    const ctx = makeCtx(true);
    const rt = buildRTSTRUCT(ctx);
    const ds = dicomParser.parseDicom(rt.bytes);
    expect(ds.string('x00080060')).toBe('RTSTRUCT');
    const rois = ds.elements.x30060020.items!;
    expect(rois.map((r) => Buffer.from(r.dataSet!.string('x30060026')!, 'latin1').toString('utf8'))).toEqual(['Tumor', 'Mandíbula']);
    const roiC = ds.elements.x30060039.items!;
    const tumorContours = roiC[0].dataSet!.elements.x30060040.items!;
    expect(tumorContours.length).toBe(9);
    const c0 = tumorContours[4].dataSet!; // corte central (z = -80)
    const pts = c0.string('x30060050')!.split('\\').map(Number);
    expect(pts[2]).toBe(-80);
    // área do contorno central ≈ π·8² ≈ 201 mm²
    const xy: [number, number][] = [];
    for (let i = 0; i < pts.length; i += 3) xy.push([pts[i], pts[i + 1]]);
    const area = Math.abs(xy.reduce((s, a, i) => { const b = xy[(i + 1) % xy.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;
    expect(area).toBeGreaterThan(170);
    expect(area).toBeLessThan(215);
    expect(c0.elements.x30060016.items![0].dataSet!.string('x00081155')).toBe('1.2.3.4.11');
    const obs = ds.elements.x30060080.items!;
    expect(obs[0].dataSet!.string('x300600a4')).toBe('GTV');
  });

  it('sem DICOM de origem: gera UIDs e doente anónimo', () => {
    const rt = buildRTSTRUCT(makeCtx(false));
    const ds = dicomParser.parseDicom(rt.bytes);
    expect(ds.string('x0020000d')!.startsWith('2.25.')).toBe(true);
    expect(ds.string('x00100020')).toBe('SURGIPLAN');
  });
});
