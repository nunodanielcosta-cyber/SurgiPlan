import { describe, expect, it } from 'vitest';
import { makePhantomWithStructures, PHANTOM_NODES, PHANTOM_STRUCTURES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { detectNodes } from '../src/core/lymph';

describe('deteção assistida de adenopatias (fantoma)', () => {
  const { volume: vol, structs } = makePhantomWithStructures(1.2);
  const seg = segment(vol, defaultSegParams(vol));
  const names = new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name]));
  const found = detectNodes(vol, seg.labels, structs, seg.depth, names, { zMin: -165, zMax: -40, midX: 0 });

  it('encontra os 4 gânglios sintéticos, com nível e eixo curto corretos', () => {
    for (const n of PHANTOM_NODES) {
      const hit = found.find((f) => Math.hypot(f.center[0] - n.c[0], f.center[1] - n.c[1], f.center[2] - n.c[2]) < 4);
      expect(hit, `gânglio em ${n.c}`).toBeTruthy();
      expect(hit!.level.startsWith(n.level)).toBe(true);
      const shortTrue = 2 * Math.min(n.r[0], n.r[1]);
      expect(Math.abs(hit!.shortAxisMm - shortTrue)).toBeLessThan(1.2);
    }
  });

  it('o gânglio de nível II com 12 mm é marcado como suspeito; poucos falsos positivos', () => {
    const ii = found.find((f) => f.level.startsWith('II'))!;
    expect(ii.side).toBe('dta.');
    expect(ii.suspicious).toBe(true);
    expect(found.length).toBeLessThanOrEqual(PHANTOM_NODES.length + 3);
  });
});
