/**
 * Descodificador JPEG sequencial (DCT, Huffman) para imagens em tons de cinzento de 8 e 12 bits:
 * JPEG Baseline (processo 1) e JPEG Extended (processos 2 e 4, DICOM 1.2.840.10008.1.2.4.51).
 * Progressivo e aritmético não são suportados.
 */

const ZIGZAG = new Int32Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]);

interface Huff {
  maxcode: Int32Array; // por comprimento 1..16
  valptr: Int32Array;
  mincode: Int32Array;
  vals: Uint8Array;
}

function buildHuff(counts: Uint8Array, vals: Uint8Array): Huff {
  const maxcode = new Int32Array(18).fill(-1), valptr = new Int32Array(17), mincode = new Int32Array(17);
  let code = 0, k = 0;
  for (let l = 1; l <= 16; l++) {
    const n = counts[l - 1];
    if (n) {
      valptr[l] = k;
      mincode[l] = code;
      code += n;
      k += n;
      maxcode[l] = code - 1;
    }
    code <<= 1;
  }
  maxcode[17] = 0x7fffffff;
  return { maxcode, valptr, mincode, vals };
}

const IDCT_COS = (() => {
  const t = new Float64Array(64);
  for (let x = 0; x < 8; x++)
    for (let u = 0; u < 8; u++) t[x * 8 + u] = (u === 0 ? Math.SQRT1_2 : 1) * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
  return t;
})();

function idct8x8(inp: Float64Array, out: Float64Array, tmp: Float64Array) {
  // linhas: tmp[v][x] = Σ_u C(u) F(v,u) cos
  for (let v = 0; v < 8; v++)
    for (let x = 0; x < 8; x++) {
      let s = 0;
      for (let u = 0; u < 8; u++) s += IDCT_COS[x * 8 + u] * inp[v * 8 + u];
      tmp[v * 8 + x] = s / 2;
    }
  for (let x = 0; x < 8; x++)
    for (let y = 0; y < 8; y++) {
      let s = 0;
      for (let v = 0; v < 8; v++) s += IDCT_COS[y * 8 + v] * tmp[v * 8 + x];
      out[y * 8 + x] = s / 2;
    }
}

export interface JpegImage {
  width: number;
  height: number;
  precision: number;
  data: Uint16Array;
}

export function decodeJpegGray(buf: Uint8Array): JpegImage {
  let p = 0;
  const u16 = () => {
    const v = (buf[p] << 8) | buf[p + 1];
    p += 2;
    return v;
  };
  if (u16() !== 0xffd8) throw new Error('JPEG sem SOI.');
  const qt: Int32Array[] = [];
  const dcT: Huff[] = [], acT: Huff[] = [];
  let width = 0, height = 0, precision = 8, qSel = 0, restart = 0;
  let compId = -1;
  let out: Uint16Array | null = null;
  while (p < buf.length) {
    if (buf[p] !== 0xff) {
      p++;
      continue;
    }
    const marker = u16();
    if (marker === 0xffd9) break;
    if (marker === 0xffff || (marker >= 0xffd0 && marker <= 0xffd7) || marker === 0xff01) continue;
    const len = u16();
    const end = p + len - 2;
    switch (marker) {
      case 0xffdb: // DQT
        while (p < end) {
          const pq = buf[p] >> 4, tq = buf[p] & 15;
          p++;
          const t = new Int32Array(64);
          for (let i = 0; i < 64; i++) t[i] = pq ? u16() : buf[p++];
          qt[tq] = t;
        }
        break;
      case 0xffc0:
      case 0xffc1: {
        precision = buf[p];
        height = (buf[p + 1] << 8) | buf[p + 2];
        width = (buf[p + 3] << 8) | buf[p + 4];
        const nf = buf[p + 5];
        if (nf !== 1) throw new Error(`JPEG com ${nf} componentes: só tons de cinzento são suportados.`);
        compId = buf[p + 6];
        if (buf[p + 7] !== 0x11) throw new Error('JPEG com subamostragem num só componente: não suportado.');
        qSel = buf[p + 8];
        break;
      }
      case 0xffc2:
      case 0xffc3:
      case 0xffc9:
      case 0xffca:
        throw new Error('JPEG progressivo/aritmético não suportado.');
      case 0xffc4: // DHT
        while (p < end) {
          const tc = buf[p] >> 4, th = buf[p] & 15;
          p++;
          const counts = buf.slice(p, p + 16);
          p += 16;
          let tot = 0;
          for (const c of counts) tot += c;
          const vals = buf.slice(p, p + tot);
          p += tot;
          (tc ? acT : dcT)[th] = buildHuff(counts, vals);
        }
        break;
      case 0xffdd:
        restart = (buf[p] << 8) | buf[p + 1];
        break;
      case 0xffda: {
        const ns = buf[p];
        if (ns !== 1 || buf[p + 1] !== compId) throw new Error('JPEG: varrimento com vários componentes não suportado.');
        const td = buf[p + 2] >> 4, ta = buf[p + 2] & 15;
        p = end;
        out = decodeScan(buf, p, width, height, precision, qt[qSel], dcT[td], acT[ta], restart);
        p = out ? scanEnd : p;
        continue;
      }
      default:
        break;
    }
    p = end;
  }
  if (!out) throw new Error('JPEG sem dados de imagem.');
  return { width, height, precision, data: out };
}

let scanEnd = 0;

function decodeScan(buf: Uint8Array, start: number, width: number, height: number, precision: number, q: Int32Array, dc: Huff, ac: Huff, restart: number): Uint16Array {
  if (!q || !dc || !ac) throw new Error('JPEG: tabelas em falta.');
  let p = start, bitBuf = 0, bitCnt = 0, hitMarker = false;
  const fill = () => {
    while (bitCnt <= 24) {
      let b = 0;
      if (!hitMarker && p < buf.length) {
        b = buf[p];
        if (b === 0xff) {
          const nx = buf[p + 1];
          if (nx === 0) {
            p += 2;
          } else {
            hitMarker = true; // marcador: devolve zeros
            b = 0;
          }
        } else p++;
      }
      bitBuf = (bitBuf << 8) | b;
      bitCnt += 8;
    }
  };
  const bit = () => {
    if (bitCnt === 0) fill();
    bitCnt--;
    return (bitBuf >>> bitCnt) & 1;
  };
  const receive = (s: number) => {
    let v = 0;
    for (let i = 0; i < s; i++) v = (v << 1) | bit();
    return v;
  };
  const extend = (v: number, s: number) => (s && v < 1 << (s - 1) ? v - (1 << s) + 1 : v);
  const decode = (h: Huff) => {
    let code = bit(), l = 1;
    while (l <= 16 && code > h.maxcode[l]) {
      code = (code << 1) | bit();
      l++;
    }
    if (l > 16) throw new Error('JPEG: código de Huffman inválido.');
    return h.vals[h.valptr[l] + code - h.mincode[l]];
  };
  const bw = Math.ceil(width / 8), bh = Math.ceil(height / 8);
  const out = new Uint16Array(width * height);
  const coef = new Float64Array(64), pix = new Float64Array(64), tmp = new Float64Array(64);
  const shift = 1 << (precision - 1), maxv = (1 << precision) - 1;
  let pred = 0, mcu = 0;
  for (let by = 0; by < bh; by++)
    for (let bx = 0; bx < bw; bx++) {
      if (restart && mcu > 0 && mcu % restart === 0) {
        // alinha ao byte e salta o marcador RSTn
        bitBuf = 0;
        bitCnt = 0;
        hitMarker = false;
        while (p < buf.length && !(buf[p] === 0xff && buf[p + 1] >= 0xd0 && buf[p + 1] <= 0xd7)) p++;
        p += 2;
        pred = 0;
      }
      mcu++;
      coef.fill(0);
      const t = decode(dc);
      pred += t ? extend(receive(t), t) : 0;
      coef[0] = pred * q[0];
      for (let k = 1; k < 64; ) {
        const rs = decode(ac);
        const r = rs >> 4, s = rs & 15;
        if (!s) {
          if (r === 15) {
            k += 16;
            continue;
          }
          break;
        }
        k += r;
        if (k > 63) break;
        coef[ZIGZAG[k]] = extend(receive(s), s) * q[k];
        k++;
      }
      idct8x8(coef, pix, tmp);
      for (let y = 0; y < 8; y++) {
        const yy = by * 8 + y;
        if (yy >= height) break;
        for (let x = 0; x < 8; x++) {
          const xx = bx * 8 + x;
          if (xx >= width) break;
          out[yy * width + xx] = Math.max(0, Math.min(maxv, Math.round(pix[y * 8 + x] + shift)));
        }
      }
    }
  // posição depois dos dados (procura o próximo marcador que não seja RST)
  while (p < buf.length && !(buf[p] === 0xff && buf[p + 1] !== 0 && !(buf[p + 1] >= 0xd0 && buf[p + 1] <= 0xd7))) p++;
  scanEnd = p;
  return out;
}
