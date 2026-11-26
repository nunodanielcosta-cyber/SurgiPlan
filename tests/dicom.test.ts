import { describe, expect, it } from 'vitest';
import { buildVolumeFromSlices, makeSeriesSampler, parseDicomSlice, summarizeSeries } from '../src/core/dicom';
import { makePhantom } from '../src/core/phantom';
import type { Vec3, Volume } from '../src/core/volume';

/** Escritor DICOM mínimo (Explicit VR Little Endian) para testes. */
function writeDicom(opts: {
  rows: number; cols: number; ipp: Vec3; iop: number[]; ps: [number, number];
  pixels: Int16Array; series: string; instance: number; modality?: string;
}): ArrayBuffer {
  const chunks: Uint8Array[] = [];
  const enc = new TextEncoder();
  const el = (group: number, elem: number, vr: string, value: Uint8Array) => {
    const long = ['OB', 'OW', 'SQ', 'UN', 'UT'].includes(vr);
    const len = value.length + (value.length % 2);
    const h = new DataView(new ArrayBuffer(long ? 12 : 8));
    h.setUint16(0, group, true);
    h.setUint16(2, elem, true);
    h.setUint8(4, vr.charCodeAt(0));
    h.setUint8(5, vr.charCodeAt(1));
    if (long) h.setUint32(8, len, true);
    else h.setUint16(6, len, true);
    const v = new Uint8Array(len);
    v.set(value);
    if (value.length % 2) v[len - 1] = vr === 'UI' ? 0 : 0x20;
    return [new Uint8Array(h.buffer), v];
  };
  const str = (s: string) => enc.encode(s);
  const us = (n: number) => new Uint8Array(new Uint16Array([n]).buffer);
  const meta = el(0x0002, 0x0010, 'UI', str('1.2.840.10008.1.2.1'));
  const metaLen = meta[0].length + meta[1].length;
  const pre = new Uint8Array(132);
  pre.set(str('DICM'), 128);
  chunks.push(pre, ...el(0x0002, 0x0000, 'UL', new Uint8Array(new Uint32Array([metaLen]).buffer)), ...meta);
  const f = (x: number) => x.toFixed(4);
  chunks.push(
    ...el(0x0008, 0x0060, 'CS', str(opts.modality ?? 'CT')),
    ...el(0x0008, 0x103e, 'LO', str('Teste')),
    ...el(0x0020, 0x000e, 'UI', str(opts.series)),
    ...el(0x0020, 0x0013, 'IS', str(String(opts.instance))),
    ...el(0x0020, 0x0032, 'DS', str(opts.ipp.map(f).join('\\'))),
    ...el(0x0020, 0x0037, 'DS', str(opts.iop.map(f).join('\\'))),
    ...el(0x0028, 0x0002, 'US', us(1)),
    ...el(0x0028, 0x0010, 'US', us(opts.rows)),
    ...el(0x0028, 0x0011, 'US', us(opts.cols)),
    ...el(0x0028, 0x0030, 'DS', str(`${f(opts.ps[0])}\\${f(opts.ps[1])}`)),
    ...el(0x0028, 0x0100, 'US', us(16)),
    ...el(0x0028, 0x0103, 'US', us(1)),
    ...el(0x0028, 0x1052, 'DS', str('-1024')),
    ...el(0x0028, 0x1053, 'DS', str('1')),
    ...el(0x7fe0, 0x0010, 'OW', new Uint8Array(opts.pixels.buffer)),
  );
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out.buffer;
}

function shuffle<T>(a: T[]): T[] {
  let seed = 7;
  const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const at = (v: Volume, p: Vec3) => {
  const i = Math.round((p[0] - v.origin[0]) / v.spacing[0]);
  const j = Math.round((p[1] - v.origin[1]) / v.spacing[1]);
  const k = Math.round((p[2] - v.origin[2]) / v.spacing[2]);
  return v.data[i + v.dims[0] * (j + v.dims[1] * k)];
};

describe('DICOM', () => {
  const ph = makePhantom(3);
  const [nx, ny, nz] = ph.dims;
  const s = ph.spacing[0];
  const probes: Vec3[] = [[0, -26, -130], [-30, -70, 22], [0, 32, -100], [40, -60, -45], [0, 0, 60]];

  it('série axial (ordem baralhada) → volume igual ao original', async () => {
    const files: ArrayBuffer[] = [];
    for (let k = 0; k < nz; k++) {
      const px = new Int16Array(nx * ny);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) px[i + nx * j] = Math.round(ph.data[i + nx * (j + ny * k)] + 1024);
      files.push(writeDicom({
        rows: ny, cols: nx, ps: [s, s], iop: [1, 0, 0, 0, 1, 0],
        ipp: [ph.origin[0], ph.origin[1], ph.origin[2] + k * s], pixels: px, series: '1.2.3', instance: k + 1,
      }));
    }
    const slices = (await Promise.all(shuffle(files).map((f) => parseDicomSlice(f)))).map((x) => x!);
    expect(slices.every(Boolean)).toBe(true);
    expect(summarizeSeries(slices)).toHaveLength(1);
    const vol = buildVolumeFromSlices(slices, 50e6);
    expect(vol.modality).toBe('CT');
    expect(vol.spacing[0]).toBeCloseTo(s, 3);
    for (const p of probes) expect(Math.abs(at(vol, p) - at(ph, p))).toBeLessThan(2);
  });

  it('série sagital (orientação não axial) → reamostrada para LPS', async () => {
    // cortes sagitais: linhas ao longo de y (posterior), colunas ao longo de -z (de cima para baixo)
    const files: ArrayBuffer[] = [];
    for (let i = 0; i < nx; i++) {
      const px = new Int16Array(ny * nz);
      for (let r = 0; r < nz; r++) {
        const k = nz - 1 - r;
        for (let j = 0; j < ny; j++) px[j + ny * r] = Math.round(ph.data[i + nx * (j + ny * k)] + 1024);
      }
      files.push(writeDicom({
        rows: nz, cols: ny, ps: [s, s], iop: [0, 1, 0, 0, 0, -1],
        ipp: [ph.origin[0] + i * s, ph.origin[1], ph.origin[2] + (nz - 1) * s], pixels: px, series: '9.9', instance: i,
        modality: 'MR',
      }));
    }
    const vol = buildVolumeFromSlices((await Promise.all(shuffle(files).map((f) => parseDicomSlice(f)))).map((x) => x!), 50e6);
    expect(vol.modality).toBe('MR');
    for (const p of probes) expect(Math.abs(at(vol, p) - at(ph, p))).toBeLessThan(2);
  });

  it('amostrador B-spline cúbico reproduz os píxeis originais e o modo "vizinho entre cortes"', async () => {
    const slices = [];
    for (let k = 40; k < 46; k++) {
      const px = new Int16Array(nx * ny);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) px[i + nx * j] = Math.round(ph.data[i + nx * (j + ny * k)] + 1024);
      slices.push((await parseDicomSlice(writeDicom({ rows: ny, cols: nx, ps: [s, s], iop: [1, 0, 0, 0, 1, 0], ipp: [ph.origin[0], ph.origin[1], ph.origin[2] + k * s], pixels: px, series: '1', instance: k })))!);
    }
    const cub = makeSeriesSampler(slices, { cubicInPlane: true, nearestBetweenSlices: true });
    let maxErr = 0;
    for (let n = 0; n < 500; n++) {
      const i = 3 + ((n * 37) % (nx - 6)), j = 3 + ((n * 53) % (ny - 6)), k = 40 + (n % 6);
      const v = cub.sample(ph.origin[0] + i * s, ph.origin[1] + j * s, ph.origin[2] + k * s);
      maxErr = Math.max(maxErr, Math.abs(v - Math.round(ph.data[i + nx * (j + ny * k)])));
    }
    expect(maxErr).toBeLessThan(0.05);
    // entre cortes: valor do corte mais próximo (k = 41 a 0,4 do espaçamento acima)
    const i = 60, j = 70;
    const v = cub.sample(ph.origin[0] + i * s, ph.origin[1] + j * s, ph.origin[2] + 41.4 * s);
    expect(Math.abs(v - Math.round(ph.data[i + nx * (j + ny * 41)]))).toBeLessThan(0.05);
  });

  it('ficheiros que não são DICOM são ignorados', async () => {
    expect(await parseDicomSlice(new TextEncoder().encode('olá').buffer as ArrayBuffer)).toBeNull();
  });
});
