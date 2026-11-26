import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { configureWasm } from '../src/core/codecs';
import { parseDicomSlice } from '../src/core/dicom';

// Em Node o .wasm é lido do disco (no browser o Vite fornece o URL)
const req = createRequire(import.meta.url);
configureWasm({
  openjpeg: { binary: readFileSync(req.resolve('@cornerstonejs/codec-openjpeg/decodewasm')) },
  charls: { binary: readFileSync(req.resolve('@cornerstonejs/codec-charls/decodewasm')) },
});

const dir = new URL('./fixtures/codecs/', import.meta.url);
const raw = readFileSync(new URL('expected.i16', dir));
const expected = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
const load = (f: string) => {
  const b = readFileSync(new URL(f, dir));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

describe('DICOM comprimido (fixtures geradas com pydicom/GDCM)', () => {
  for (const [file, name] of [
    ['raw.dcm', 'não comprimido'],
    ['rle.dcm', 'RLE Lossless'],
    ['jpegll.dcm', 'JPEG Lossless SV1'],
    ['jls.dcm', 'JPEG-LS'],
    ['j2k.dcm', 'JPEG 2000 lossless'],
  ]) {
    it(`${name}: píxeis idênticos à referência`, async () => {
      const s = await parseDicomSlice(load(file));
      expect(s).not.toBeNull();
      expect(s!.rows * s!.cols).toBe(expected.length);
      let maxErr = 0;
      for (let i = 0; i < expected.length; i++) maxErr = Math.max(maxErr, Math.abs(s!.pixels[i] - expected[i]));
      expect(maxErr).toBe(0);
    });
  }
});
