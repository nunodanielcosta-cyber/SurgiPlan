/**
 * Ficheiro de plano SurgiPlan (.surgiplan): contentor gzip com
 *   "SURGIPLAN" | versão (u8) | tamanho do JSON (u32) | JSON | blocos binários
 * Cada bloco: nome (u8 len + utf8) | tipo (u8) | tamanho em bytes (u32) | bytes.
 * Volumes de etiquetas são guardados em RLE (muito compactos).
 */
export const PLAN_MAGIC = 'SURGIPLAN';
export const PLAN_VERSION = 1;

type Arr = Uint8Array | Uint16Array | Int16Array | Int32Array | Float32Array;
const TYPES: Record<string, number> = { Uint8Array: 1, Uint16Array: 2, Int16Array: 3, Int32Array: 4, Float32Array: 5 };
const CTORS: Record<number, new (b: ArrayBuffer) => Arr> = { 1: Uint8Array, 2: Uint16Array, 3: Int16Array, 4: Int32Array, 5: Float32Array };

// ---------------------------------------------------------------- RLE
/** RLE de um volume de etiquetas: pares (valor, comprimento em varint). */
export function rleEncode(a: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < a.length) {
    const v = a[i];
    let j = i + 1;
    while (j < a.length && a[j] === v) j++;
    out.push(v);
    let n = j - i;
    while (n >= 0x80) {
      out.push((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    out.push(n);
    i = j;
  }
  return Uint8Array.from(out);
}

export function rleDecode(r: Uint8Array, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let o = 0, i = 0;
  while (i < r.length && o < length) {
    const v = r[i++];
    let n = 0, shift = 0, b: number;
    do {
      b = r[i++];
      n |= (b & 0x7f) << shift;
      shift += 7;
    } while (b & 0x80);
    out.fill(v, o, Math.min(length, o + n));
    o += n;
  }
  if (o !== length) throw new Error('Plano corrompido (RLE).');
  return out;
}

// ---------------------------------------------------------------- assinatura do volume
/** Assinatura de uma imagem para confirmar que o plano corresponde à TAC aberta. */
export function volumeChecksum(data: Float32Array): number {
  let h = 0x811c9dc5;
  const step = Math.max(1, Math.floor(data.length / 200000));
  for (let i = 0; i < data.length; i += step) {
    h ^= Math.round(data[i]) & 0xffff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// ---------------------------------------------------------------- gzip
async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const s = new Blob([data]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(s).arrayBuffer());
}

// ---------------------------------------------------------------- contentor
export async function packPlan(meta: unknown, blocks: Record<string, Arr>): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const json = enc.encode(JSON.stringify(meta));
  const parts: Uint8Array[] = [enc.encode(PLAN_MAGIC), Uint8Array.of(PLAN_VERSION)];
  const u32 = (n: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, true);
    return b;
  };
  parts.push(u32(json.length), json);
  for (const [name, arr] of Object.entries(blocks)) {
    const nb = enc.encode(name);
    const t = TYPES[arr.constructor.name];
    if (!t) throw new Error(`Tipo não suportado: ${name}`);
    const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    parts.push(Uint8Array.of(nb.length), nb, Uint8Array.of(t), u32(bytes.length), bytes);
  }
  const total = parts.reduce((a, p) => a + p.length, 0);
  const raw = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    raw.set(p, o);
    o += p.length;
  }
  return pipe(raw, new CompressionStream('gzip'));
}

export async function unpackPlan<M>(file: Uint8Array): Promise<{ meta: M; blocks: Record<string, Arr> }> {
  const raw = await pipe(file, new DecompressionStream('gzip')).catch(() => {
    throw new Error('O ficheiro não é um plano SurgiPlan válido.');
  });
  const dec = new TextDecoder();
  if (dec.decode(raw.subarray(0, PLAN_MAGIC.length)) !== PLAN_MAGIC) throw new Error('O ficheiro não é um plano SurgiPlan.');
  const ver = raw[PLAN_MAGIC.length];
  if (ver > PLAN_VERSION) throw new Error(`Plano criado por uma versão mais recente (v${ver}).`);
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let o = PLAN_MAGIC.length + 1;
  const jl = dv.getUint32(o, true);
  o += 4;
  const meta = JSON.parse(dec.decode(raw.subarray(o, o + jl))) as M;
  o += jl;
  const blocks: Record<string, Arr> = {};
  while (o < raw.length) {
    const nl = raw[o++];
    const name = dec.decode(raw.subarray(o, o + nl));
    o += nl;
    const t = raw[o++];
    const len = dv.getUint32(o, true);
    o += 4;
    const copy = raw.slice(o, o + len).buffer;
    blocks[name] = new CTORS[t](copy);
    o += len;
  }
  return { meta, blocks };
}
