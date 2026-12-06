import { describe, expect, it } from 'vitest';
import { buildRTSTRUCT, buildSEG, hexToDicomLab, type ExportContext } from '../src/core/dicomExport';
import { dicomKind, dicomLabToHex, parseSegmentationObject } from '../src/core/dicomImport';
import type { Volume } from '../src/core/volume';

function ctx(): ExportContext {
  const dims: [number, number, number] = [40, 30, 20];
  const n = dims[0] * dims[1] * dims[2];
  const volume = { dims, spacing: [1, 1, 2], origin: [-20, -15, -100], data: new Float32Array(n), modality: 'CT' } as unknown as Volume;
  const structs = new Uint8Array(n);
  for (let k = 0; k < dims[2]; k++)
    for (let j = 0; j < dims[1]; j++)
      for (let i = 0; i < dims[0]; i++) {
        const x = -20 + i, y = -15 + j, z = -100 + 2 * k;
        const q = i + dims[0] * (j + dims[1] * k);
        const r = Math.hypot(x, y, z + 80);
        if (r <= 9 && r > 4) structs[q] = 3; // casca (com buraco) para testar a paridade
        else if (i >= 2 && i < 6 && j >= 2 && j < 6 && k >= 2 && k < 4) structs[q] = 7;
      }
  return { volume, structs, structures: [{ id: 3, name: 'Tumor', color: '#9c27b0', rtType: 'GTV' }, { id: 7, name: 'Mandíbula', color: '#f5f0dc' }], refs: null };
}
const dice = (a: Set<number>, b: Set<number>) => {
  let i = 0;
  for (const x of a) if (b.has(x)) i++;
  return (2 * i) / (a.size + b.size);
};
const truth = (c: ExportContext, id: number) => new Set([...c.structs.keys()].filter((q) => c.structs[q] === id));
const toBuf = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

describe('importação DICOM (RTSTRUCT e SEG)', () => {
  it('cor CIELab ida e volta', () => {
    const h = dicomLabToHex(hexToDicomLab('#9c27b0'));
    const d = [1, 3, 5].map((o) => Math.abs(parseInt(h.slice(o, o + 2), 16) - parseInt('9c27b0'.slice(o - 1, o + 1), 16)));
    expect(Math.max(...d)).toBeLessThanOrEqual(2);
  });
  it('RTSTRUCT exportado lê-se de volta (Dice > 0,95, com buracos)', () => {
    const c = ctx();
    const buf = toBuf(buildRTSTRUCT(c).bytes);
    expect(dicomKind(buf)).toBe('RTSTRUCT');
    const r = parseSegmentationObject(buf, c.volume);
    expect(r.structures.map((s) => s.name)).toEqual(['Tumor', 'Mandíbula']);
    expect(r.structures[0].rtType).toBe('GTV');
    expect(r.structures[0].color).toBe('#9c27b0');
    expect(dice(new Set(r.structures[0].voxels), truth(c, 3))).toBeGreaterThan(0.95);
    expect(dice(new Set(r.structures[1].voxels), truth(c, 7))).toBeGreaterThan(0.95);
  });
  it('SEG exportado lê-se de volta exatamente', () => {
    const c = ctx();
    const buf = toBuf(buildSEG(c).bytes);
    expect(dicomKind(buf)).toBe('SEG');
    const r = parseSegmentationObject(buf, c.volume);
    expect(r.structures.length).toBe(2);
    expect(dice(new Set(r.structures.find((s) => s.name === 'Tumor')!.voxels), truth(c, 3))).toBe(1);
    expect(dice(new Set(r.structures.find((s) => s.name === 'Mandíbula')!.voxels), truth(c, 7))).toBe(1);
  });
});
