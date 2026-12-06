import { describe, expect, it } from 'vitest';
import jpegJs from 'jpeg-js';
import { decodeJpegGray } from '../src/core/jpegExtended';

const ZZ = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];

/** Comprimentos de Huffman (≤ 16) para as frequências dadas; o símbolo 256 (fictício) fica com o código só de 1s. */
function huffLengths(freq: Map<number, number>): Map<number, number> {
  const f = new Map(freq);
  f.set(256, 0.5);
  type N = { w: number; syms: number[] };
  let nodes: N[] = [...f].map(([s, w]) => ({ w, syms: [s] }));
  const len = new Map<number, number>([...f.keys()].map((s) => [s, 0]));
  if (nodes.length === 1) return new Map([[nodes[0].syms[0], 1]]);
  while (nodes.length > 1) {
    nodes.sort((a, b) => a.w - b.w);
    const [a, b] = nodes.splice(0, 2);
    for (const s of [...a.syms, ...b.syms]) len.set(s, len.get(s)! + 1);
    nodes.push({ w: a.w + b.w, syms: [...a.syms, ...b.syms] });
  }
  return len;
}

class BitWriter {
  bytes: number[] = [];
  acc = 0;
  n = 0;
  put(v: number, nb: number) {
    for (let i = nb - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((v >> i) & 1);
      this.n++;
      if (this.n === 8) {
        this.bytes.push(this.acc);
        if (this.acc === 0xff) this.bytes.push(0);
        this.acc = 0;
        this.n = 0;
      }
    }
  }
  flush() {
    if (this.n) this.put((1 << (8 - this.n)) - 1, 8 - this.n);
  }
}

/** Codificador JPEG sequencial mínimo (cinzento, precisão 8 ou 12; SOF1 para 12 bits). */
function encodeGray(img: Uint16Array, w: number, h: number, P: number, qv: number, restart = 0): Uint8Array {
  const q = new Array(64).fill(qv);
  const bw = Math.ceil(w / 8), bh = Math.ceil(h / 8);
  const shift = 1 << (P - 1);
  const blocks: number[][] = [];
  for (let by = 0; by < bh; by++)
    for (let bx = 0; bx < bw; bx++) {
      const F: number[] = [];
      for (let v = 0; v < 8; v++)
        for (let u = 0; u < 8; u++) {
          let s = 0;
          for (let y = 0; y < 8; y++)
            for (let x = 0; x < 8; x++) {
              const xx = Math.min(w - 1, bx * 8 + x), yy = Math.min(h - 1, by * 8 + y);
              s += (img[yy * w + xx] - shift) * Math.cos(((2 * x + 1) * u * Math.PI) / 16) * Math.cos(((2 * y + 1) * v * Math.PI) / 16);
            }
          F[v * 8 + u] = (0.25 * (u ? 1 : Math.SQRT1_2) * (v ? 1 : Math.SQRT1_2) * s);
        }
      blocks.push(ZZ.map((n, k) => Math.round(F[n] / q[k])));
    }
  const cat = (v: number) => (v === 0 ? 0 : Math.floor(Math.log2(Math.abs(v))) + 1);
  const bitsOf = (v: number, s: number) => (v >= 0 ? v : v + (1 << s) - 1);
  // símbolos
  type Sym = { dc?: number; ac?: number; v: number; s: number; rst?: boolean };
  const seq: Sym[] = [];
  let pred = 0;
  blocks.forEach((b, i) => {
    if (restart && i > 0 && i % restart === 0) {
      seq.push({ v: 0, s: 0, rst: true });
      pred = 0;
    }
    const d = b[0] - pred;
    pred = b[0];
    seq.push({ dc: cat(d), v: d, s: cat(d) });
    let run = 0;
    let last = 63;
    while (last > 0 && b[last] === 0) last--;
    for (let k = 1; k <= last; k++) {
      if (b[k] === 0) {
        run++;
        if (run === 16) {
          seq.push({ ac: 0xf0, v: 0, s: 0 });
          run = 0;
        }
        continue;
      }
      const s = cat(b[k]);
      seq.push({ ac: (run << 4) | s, v: b[k], s });
      run = 0;
    }
    if (last < 63) seq.push({ ac: 0, v: 0, s: 0 });
  });
  const fdc = new Map<number, number>(), fac = new Map<number, number>();
  for (const s of seq) {
    if (s.dc !== undefined) fdc.set(s.dc, (fdc.get(s.dc) ?? 0) + 1);
    if (s.ac !== undefined) fac.set(s.ac, (fac.get(s.ac) ?? 0) + 1);
  }
  const table = (freq: Map<number, number>) => {
    const L = huffLengths(freq);
    const syms = [...L].sort((a, b) => a[1] - b[1] || (a[0] === 256 ? 1 : b[0] === 256 ? -1 : a[0] - b[0]));
    if (syms.some(([, l]) => l > 16)) throw new Error('comprimento > 16');
    const codes = new Map<number, [number, number]>();
    let code = 0, prevL = syms[0][1];
    for (const [s, l] of syms) {
      code <<= l - prevL;
      prevL = l;
      codes.set(s, [code, l]);
      code++;
    }
    const counts = new Array(16).fill(0);
    const vals: number[] = [];
    for (const [s, l] of syms) if (s !== 256) { counts[l - 1]++; vals.push(s); }
    return { codes, counts, vals };
  };
  const DC = table(fdc), AC = table(fac);
  const bw2 = new BitWriter();
  let rstN = 0;
  const data: number[] = [];
  for (const s of seq) {
    if (s.rst) {
      bw2.flush();
      data.push(...bw2.bytes, 0xff, 0xd0 + (rstN++ % 8));
      bw2.bytes = [];
      continue;
    }
    const [c, l] = s.dc !== undefined ? DC.codes.get(s.dc)! : AC.codes.get(s.ac!)!;
    bw2.put(c, l);
    if (s.s) bw2.put(bitsOf(s.v, s.s), s.s);
  }
  bw2.flush();
  data.push(...bw2.bytes);
  const seg = (m: number, body: number[]) => [0xff, m, ((body.length + 2) >> 8) & 255, (body.length + 2) & 255, ...body];
  const pq = P > 8 ? 1 : 0;
  const dqt = [(pq << 4) | 0, ...q.flatMap((x) => (pq ? [x >> 8, x & 255] : [x]))];
  const out = [
    0xff, 0xd8,
    ...seg(0xdb, dqt),
    ...seg(P > 8 ? 0xc1 : 0xc0, [P, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]),
    ...seg(0xc4, [0x00, ...DC.counts, ...DC.vals]),
    ...seg(0xc4, [0x10, ...AC.counts, ...AC.vals]),
    ...(restart ? seg(0xdd, [restart >> 8, restart & 255]) : []),
    ...seg(0xda, [1, 1, 0x00, 0, 63, 0]),
    ...data,
    0xff, 0xd9,
  ];
  return Uint8Array.from(out);
}

function image(w: number, h: number, max: number) {
  const a = new Uint16Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const r = Math.hypot(x - w / 2, y - h / 2);
      a[y * w + x] = Math.round(Math.max(0, Math.min(max, (r < w / 3 ? 0.7 : 0.15) * max + 0.1 * max * Math.sin(x / 5) * Math.cos(y / 7))));
    }
  return a;
}

describe('JPEG sequencial de 8 e 12 bits', () => {
  it('12 bits (Extended): ida e volta quase sem perdas, com marcadores de reinício', () => {
    const w = 37, h = 29;
    const img = image(w, h, 4095);
    const jpg = encodeGray(img, w, h, 12, 1, 3);
    const d = decodeJpegGray(jpg);
    expect(d.precision).toBe(12);
    expect([d.width, d.height]).toEqual([w, h]);
    let mx = 0;
    for (let i = 0; i < img.length; i++) mx = Math.max(mx, Math.abs(d.data[i] - img[i]));
    expect(mx).toBeLessThanOrEqual(2);
  });
  it('12 bits com quantização: erro limitado pela quantização', () => {
    const w = 64, h = 48;
    const img = image(w, h, 4095);
    const d = decodeJpegGray(encodeGray(img, w, h, 12, 16));
    let se = 0;
    for (let i = 0; i < img.length; i++) se += (d.data[i] - img[i]) ** 2;
    expect(Math.sqrt(se / img.length)).toBeLessThan(10);
  });
  it('8 bits: coincide com o jpeg-js', () => {
    const w = 40, h = 24;
    const img = image(w, h, 255);
    const jpg = encodeGray(img, w, h, 8, 4);
    const a = decodeJpegGray(jpg);
    const b = jpegJs.decode(jpg, { useTArray: true, formatAsRGBA: false });
    let mx = 0;
    for (let i = 0; i < w * h; i++) mx = Math.max(mx, Math.abs(a.data[i] - b.data[i * (b.data.length / (w * h))]));
    expect(mx).toBeLessThanOrEqual(1);
  });
});

describe('JPEG Extended no leitor DICOM', () => {
  it('decodeFrame aceita 1.2.840.10008.1.2.4.51 (12 bits com sinal)', async () => {
    const { decodeFrame, SUPPORTED_COMPRESSED_TS } = await import('../src/core/codecs');
    expect(SUPPORTED_COMPRESSED_TS.has('1.2.840.10008.1.2.4.51')).toBe(true);
    const w = 16, h = 16;
    const img = image(w, h, 4095);
    const px = await decodeFrame('1.2.840.10008.1.2.4.51', encodeGray(img, w, h, 12, 1), { rows: h, cols: w, bitsAllocated: 16, signed: false });
    expect(Math.abs(px[40] - img[40])).toBeLessThanOrEqual(2);
  });
});
