import { describe, expect, it } from 'vitest';
import { packPlan, rleDecode, rleEncode, unpackPlan, volumeChecksum } from '../src/core/planFile';

describe('ficheiro de plano', () => {
  it('RLE ida e volta (inclui corridas longas)', () => {
    const a = new Uint8Array(3_000_000);
    a.fill(3, 1000, 2_500_000);
    for (let i = 0; i < 5000; i++) a[2_600_000 + i] = i % 7;
    const r = rleEncode(a);
    expect(r.length).toBeLessThan(20000);
    const d = rleDecode(r, a.length);
    let same = d.length === a.length;
    for (let i = 0; same && i < a.length; i++) if (d[i] !== a[i]) same = false;
    expect(same).toBe(true);
  });

  it('contentor gzip com JSON e blocos tipados', async () => {
    const labels = new Uint8Array(1000).fill(2);
    const idx = Int32Array.from([1, 5, 900]);
    const img = Float32Array.from([1.5, -1024, 3]);
    const buf = await packPlan({ a: 1, nome: 'ç' }, { labels: rleEncode(labels), idx, img, u16: Uint16Array.from([7, 65535]) });
    const { meta, blocks } = await unpackPlan<{ a: number; nome: string }>(buf);
    expect(meta).toEqual({ a: 1, nome: 'ç' });
    expect(rleDecode(blocks.labels as Uint8Array, 1000)).toEqual(labels);
    expect(blocks.idx).toEqual(idx);
    expect(blocks.img).toEqual(img);
    expect(blocks.u16).toEqual(Uint16Array.from([7, 65535]));
    await expect(unpackPlan(new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });

  it('assinatura distingue volumes', () => {
    const a = new Float32Array(10000).map((_, i) => i % 300);
    const b = a.slice();
    b[0] = 999;
    expect(volumeChecksum(a)).toBe(volumeChecksum(a.slice()));
    expect(volumeChecksum(a)).not.toBe(volumeChecksum(b));
  });
});
