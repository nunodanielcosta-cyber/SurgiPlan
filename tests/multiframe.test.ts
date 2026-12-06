import { describe, expect, it } from 'vitest';
import { writeDicomFile, type Item } from '../src/core/dicomExport';
import { buildVolumeFromSlices, parseDicomFile } from '../src/core/dicom';

/** Enhanced CT sintético: 5 frames 8×6, posições por frame e rescale partilhado. */
function enhancedCT(perFrameRescale: boolean): ArrayBuffer {
  const rows = 6, cols = 8, nF = 5;
  const raw = new Int16Array(rows * cols * nF);
  for (let f = 0; f < nF; f++) for (let q = 0; q < rows * cols; q++) raw[f * rows * cols + q] = 1000 + 100 * f + q;
  const pix = new Uint8Array(raw.buffer);
  const ds: Item = [
    [0x00080016, 'UI', '1.2.840.10008.5.1.4.1.1.2.1'],
    [0x00080018, 'UI', '1.2.3.4.5'],
    [0x00080060, 'CS', 'CT'],
    [0x0008103e, 'LO', 'Enhanced'],
    [0x0020000d, 'UI', '1.2.3'],
    [0x0020000e, 'UI', '1.2.3.4'],
    [0x00200052, 'UI', '1.2.3.9'],
    [0x00280002, 'US', 1],
    [0x00280004, 'CS', 'MONOCHROME2'],
    [0x00280008, 'IS', String(nF)],
    [0x00280010, 'US', rows],
    [0x00280011, 'US', cols],
    [0x00280100, 'US', 16],
    [0x00280101, 'US', 16],
    [0x00280102, 'US', 15],
    [0x00280103, 'US', 1],
    [0x52009229, 'SQ', [[
      [0x00209116, 'SQ', [[[0x00200037, 'DS', [1, 0, 0, 0, 1, 0]]]]],
      [0x00289110, 'SQ', [[[0x00280030, 'DS', [0.5, 0.7]], [0x00180050, 'DS', 2]]]],
      ...(perFrameRescale ? [] : [[0x00289145, 'SQ', [[[0x00281052, 'DS', -1024], [0x00281053, 'DS', 1]]]]] as Item),
    ]]],
    [0x52009230, 'SQ', Array.from({ length: nF }, (_, f) => [
      [0x00209113, 'SQ', [[[0x00200032, 'DS', [-10, -20, 50 - 2 * f]]]]],
      ...(perFrameRescale ? [[0x00289145, 'SQ', [[[0x00281052, 'DS', -1000 - f], [0x00281053, 'DS', 1]]]]] as Item : []),
    ] as Item)],
    [0x7fe00010, 'OB', pix],
  ];
  const b = writeDicomFile('1.2.840.10008.5.1.4.1.1.2.1', '1.2.3.4.5', ds);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

describe('DICOM multi-frame (Enhanced CT)', () => {
  it('separa os frames com a posição e o rescale de cada um', async () => {
    const s = await parseDicomFile(enhancedCT(false));
    expect(s.length).toBe(5);
    expect(s.map((x) => x.ipp[2])).toEqual([50, 48, 46, 44, 42]);
    expect(s[0].pixelSpacing).toEqual([0.5, 0.7]);
    expect(s[2].pixels[3]).toBe(1000 + 200 + 3 - 1024);
    const v = buildVolumeFromSlices(s);
    // o volume pode ser reamostrado em z: a extensão mantém-se (4 intervalos de 2 mm)
    expect((v.dims[2] - 1) * v.spacing[2]).toBeCloseTo(8, 1);
  });
  it('rescale por frame', async () => {
    const s = await parseDicomFile(enhancedCT(true));
    expect(s[4].pixels[0]).toBe(1000 + 400 - 1004);
  });
});
