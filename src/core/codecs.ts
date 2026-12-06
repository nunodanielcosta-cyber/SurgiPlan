/**
 * Descodificação de Pixel Data DICOM comprimido.
 *   RLE Lossless ........................ 1.2.840.10008.1.2.5        (JS próprio)
 *   JPEG Lossless (proc. 14, SV1) ...... 1.2.840.10008.1.2.4.57/.70 (jpeg-lossless-decoder-js)
 *   JPEG Baseline 8 bits ............... 1.2.840.10008.1.2.4.50     (jpeg-js)
 *   JPEG Extended 12 bits .............. 1.2.840.10008.1.2.4.51     (jpegExtended.ts)
 *   JPEG-LS ............................ 1.2.840.10008.1.2.4.80/.81 (CharLS, WebAssembly)
 *   JPEG 2000 .......................... 1.2.840.10008.1.2.4.90/.91 (OpenJPEG, WebAssembly)
 */
import { Decoder as LosslessDecoder } from 'jpeg-lossless-decoder-js';
import jpegJs from 'jpeg-js';
import { decodeJpegGray } from './jpegExtended';

export const TS = {
  implicitLE: '1.2.840.10008.1.2',
  explicitLE: '1.2.840.10008.1.2.1',
  explicitBE: '1.2.840.10008.1.2.2',
  deflate: '1.2.840.10008.1.2.1.99',
  rle: '1.2.840.10008.1.2.5',
  jpegBaseline: '1.2.840.10008.1.2.4.50',
  jpegExtended: '1.2.840.10008.1.2.4.51',
  jpegLossless: '1.2.840.10008.1.2.4.57',
  jpegLosslessSV1: '1.2.840.10008.1.2.4.70',
  jpegLS: '1.2.840.10008.1.2.4.80',
  jpegLSNear: '1.2.840.10008.1.2.4.81',
  j2kLossless: '1.2.840.10008.1.2.4.90',
  j2k: '1.2.840.10008.1.2.4.91',
  htj2kLossless: '1.2.840.10008.1.2.4.201',
  htj2kLosslessRPCL: '1.2.840.10008.1.2.4.202',
  htj2k: '1.2.840.10008.1.2.4.203',
} as const;

export const UNCOMPRESSED_TS = new Set<string>([TS.implicitLE, TS.explicitLE, TS.explicitBE]);
export const SUPPORTED_COMPRESSED_TS = new Set<string>([
  TS.rle, TS.jpegBaseline, TS.jpegExtended, TS.jpegLossless, TS.jpegLosslessSV1, TS.jpegLS, TS.jpegLSNear,
  TS.j2kLossless, TS.j2k, TS.htj2kLossless, TS.htj2kLosslessRPCL, TS.htj2k,
]);

export interface FrameInfo {
  rows: number;
  cols: number;
  bitsAllocated: number;
  signed: boolean;
}

// ---------------------------------------------------------------- WebAssembly (carregamento preguiçoso)
type WasmFactory = (opts: Record<string, unknown>) => Promise<any>;
interface WasmSource {
  /** URL do .wasm (browser) */
  url?: string;
  /** binário já lido (testes em Node) */
  binary?: ArrayBuffer | Uint8Array;
}
const wasmConfig: { openjpeg: WasmSource; charls: WasmSource } = { openjpeg: {}, charls: {} };
let openjpegPromise: Promise<any> | null = null;
let charlsPromise: Promise<any> | null = null;

export function configureWasm(cfg: { openjpeg?: WasmSource; charls?: WasmSource }) {
  if (cfg.openjpeg) wasmConfig.openjpeg = cfg.openjpeg;
  if (cfg.charls) wasmConfig.charls = cfg.charls;
}

function moduleOpts(src: WasmSource) {
  const o: Record<string, unknown> = {};
  if (src.binary) o.wasmBinary = src.binary;
  if (src.url) o.locateFile = () => src.url;
  return o;
}

async function getOpenJPEG() {
  if (!openjpegPromise) {
    openjpegPromise = import('@cornerstonejs/codec-openjpeg/decodewasmjs').then((m) => {
      const f = ((m as any).default ?? m) as WasmFactory;
      return f(moduleOpts(wasmConfig.openjpeg));
    });
  }
  return openjpegPromise;
}
async function getCharLS() {
  if (!charlsPromise) {
    charlsPromise = import('@cornerstonejs/codec-charls/decodewasmjs').then((m) => {
      const f = ((m as any).default ?? m) as WasmFactory;
      return f(moduleOpts(wasmConfig.charls));
    });
  }
  return charlsPromise;
}

// ---------------------------------------------------------------- RLE
/** RLE Lossless DICOM (PS3.5 anexo G): segmentos PackBits, byte mais significativo primeiro. */
export function decodeRLE(data: Uint8Array, info: FrameInfo): Uint8Array {
  const n = info.rows * info.cols;
  const bytesPerSample = info.bitsAllocated / 8;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const nSeg = dv.getUint32(0, true);
  if (nSeg !== bytesPerSample) throw new Error(`RLE: ${nSeg} segmentos (esperado ${bytesPerSample}; imagens a cores não suportadas).`);
  const out = new Uint8Array(n * bytesPerSample);
  for (let s = 0; s < nSeg; s++) {
    const start = dv.getUint32(4 + s * 4, true);
    const end = s + 1 < nSeg ? dv.getUint32(4 + (s + 1) * 4, true) : data.length;
    // byte de ordem (nSeg-1-s) em little-endian: segmento 0 = MSB
    const byteIndex = bytesPerSample - 1 - s;
    let o = 0, p = start;
    while (o < n && p < end) {
      const c = (data[p++] << 24) >> 24; // int8
      if (c >= 0) {
        for (let k = 0; k <= c && o < n; k++) out[o++ * bytesPerSample + byteIndex] = data[p++];
      } else if (c !== -128) {
        const v = data[p++];
        for (let k = 0; k < 1 - c && o < n; k++) out[o++ * bytesPerSample + byteIndex] = v;
      }
    }
  }
  return out; // little-endian
}

// ---------------------------------------------------------------- entrada única

/**
 * Descodifica uma imagem (um frame) e devolve as amostras como Int32/Float (sem rescale).
 */
export async function decodeFrame(ts: string, data: Uint8Array, info: FrameInfo): Promise<Float32Array> {
  const n = info.rows * info.cols;
  const out = new Float32Array(n);
  const fromBytesLE = (bytes: Uint8Array, bitsAllocated: number) => {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bitsAllocated === 16) {
      if (bytes.byteLength < n * 2) throw new Error('Dados descomprimidos insuficientes.');
      for (let i = 0; i < n; i++) out[i] = info.signed ? dv.getInt16(i * 2, true) : dv.getUint16(i * 2, true);
    } else if (bitsAllocated === 8) {
      for (let i = 0; i < n; i++) out[i] = info.signed ? dv.getInt8(i) : dv.getUint8(i);
    } else throw new Error(`BitsAllocated=${bitsAllocated} não suportado.`);
  };

  switch (ts) {
    case TS.rle: {
      fromBytesLE(decodeRLE(data, info), info.bitsAllocated);
      return out;
    }
    case TS.jpegLossless:
    case TS.jpegLosslessSV1: {
      const dec = new LosslessDecoder();
      const copy = data.slice();
      const res = dec.decompress(copy.buffer, 0, copy.byteLength) as ArrayBuffer;
      const bytes = new Uint8Array(res);
      // o descodificador devolve 16 bits sem sinal quando a precisão > 8
      const bps = bytes.byteLength >= n * 2 ? 16 : 8;
      fromBytesLE(bytes, bps);
      if (info.signed && bps === 16) for (let i = 0; i < n; i++) if (out[i] >= 32768) out[i] -= 65536;
      return out;
    }
    case TS.jpegBaseline: {
      const img = jpegJs.decode(data, { useTArray: true, formatAsRGBA: false, tolerantDecoding: true });
      const comps = img.data.length / (img.width * img.height);
      for (let i = 0; i < n; i++) out[i] = img.data[i * comps];
      return out;
    }
    case TS.jpegLS:
    case TS.jpegLSNear: {
      const charls = await getCharLS();
      const dec = new charls.JpegLSDecoder();
      try {
        dec.getEncodedBuffer(data.length).set(data);
        dec.decode();
        const fi = dec.getFrameInfo();
        const bytes: Uint8Array = dec.getDecodedBuffer();
        fromBytesLE(new Uint8Array(bytes), fi.bitsPerSample > 8 ? 16 : 8);
      } finally {
        dec.delete?.();
      }
      return out;
    }
    case TS.j2kLossless:
    case TS.j2k:
    case TS.htj2kLossless:
    case TS.htj2kLosslessRPCL:
    case TS.htj2k: {
      const oj = await getOpenJPEG();
      const dec = new oj.J2KDecoder();
      try {
        dec.getEncodedBuffer(data.length).set(data);
        dec.decode();
        const fi = dec.getFrameInfo();
        const bytes: Uint8Array = dec.getDecodedBuffer();
        fromBytesLE(new Uint8Array(bytes), fi.bitsPerSample > 8 ? 16 : 8);
      } finally {
        dec.delete?.();
      }
      return out;
    }
    case TS.jpegExtended: {
      const img = decodeJpegGray(data);
      for (let i = 0; i < n; i++) out[i] = img.data[i];
      // amostras com sinal guardadas em complemento de 2 na precisão do JPEG
      if (info.signed) {
        const half = 1 << (img.precision - 1);
        for (let i = 0; i < n; i++) if (out[i] >= half) out[i] -= 2 * half;
      }
      return out;
    }
    default:
      throw new Error(`Sintaxe de transferência não suportada: ${ts}. Converta com "gdcmconv --raw".`);
  }
}
