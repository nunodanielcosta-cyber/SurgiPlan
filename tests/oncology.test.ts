import { describe, expect, it } from 'vitest';
import { makePhantomWithStructures, PHANTOM_STRUCTURES, PHANTOM_NODES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { estimateNerves, marginMask, neckLevels, rasterTube, removedPerStructure, resectWithMargin, tumorBoneRelation } from '../src/core/oncology';
import type { EditContext } from '../src/core/edits';

describe('oncologia (fantoma)', () => {
  const { volume: vol, structs } = makePhantomWithStructures(1.2);
  const seg = segment(vol, defaultSegParams(vol));
  const names = new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name]));
  const idOf = (n: string) => PHANTOM_STRUCTURES.findIndex((s) => s.name === n) + 1;
  const ctx: EditContext = { labels: seg.labels, depth: seg.depth, dims: vol.dims, spacing: vol.spacing, origin: vol.origin };
  const vv = vol.spacing[0] ** 3;

  it('margem de 10 mm à volta do tumor laríngeo e ressecção em bloco', () => {
    const tumor = new Set([idOf('Tumor (fantoma)')]);
    const { mask } = marginMask(ctx, structs, tumor, 10);
    let n = 0, t = 0;
    for (let i = 0; i < mask.length; i++) {
      if (mask[i]) n++;
      if (structs[i] === idOf('Tumor (fantoma)')) t++;
    }
    expect(n).toBeGreaterThan(5 * t); // margem bem maior que o tumor
    const before = seg.labels.slice();
    const d = resectWithMargin(ctx, mask, { includeBone: false, includeSkin: false });
    const rows = removedPerStructure(d, structs, names, vv);
    expect(rows.find((r) => r.name === 'Tumor (fantoma)')!.pct).toBeGreaterThan(99);
    expect(rows.some((r) => r.name === 'Cartilagem tiroide')).toBe(true);
    seg.labels.set(before);
  });

  it('relação tumor–mandíbula (tumor colocado junto ao corpo mandibular)', () => {
    // tumor sintético de 8 mm de raio, encostado à face lingual do corpo mandibular esquerdo
    const s2 = structs.slice();
    for (const i of rasterTube(vol, [[30, -62, -40], [30, -62, -40]], 8)) s2[i] = 200;
    const mand = new Uint8Array(structs.length);
    for (let i = 0; i < mand.length; i++) if (structs[i] === idOf('Mandíbula')) mand[i] = 1;
    const r = tumorBoneRelation(vol, s2, new Set([200]), mand, 10)!;
    expect(r.minDistMm).toBeLessThan(3);
    expect(r.contactAreaMm2).toBeGreaterThan(5);
    expect(r.boneHeightMm).toBeGreaterThan(10);
    expect(Math.abs(r.tumorThicknessMm - 16)).toBeLessThan(4);
  });

  it('níveis do esvaziamento: o gânglio de nível II cai em IIA dta.', () => {
    const lv = neckLevels(vol, seg.labels, structs, seg.depth, names, 0);
    expect(lv.size).toBeGreaterThan(6);
    const n1 = PHANTOM_NODES[0].c;
    const [nx, ny] = vol.dims;
    const id = Math.round((n1[0] - vol.origin[0]) / 1.2) + nx * (Math.round((n1[1] - vol.origin[1]) / 1.2) + ny * Math.round((n1[2] - vol.origin[2]) / 1.2));
    const key = [...lv].find(([, v]) => v.includes(id))?.[0];
    expect(key).toBe('IIA dta.');
  });

  it('trajetos nervosos estimados (espinhal acessório e marginal mandibular, bilaterais)', () => {
    const nv = estimateNerves(vol, structs, names, 0);
    expect(nv.filter((n) => n.name.startsWith('Nervo espinhal')).length).toBe(2);
    expect(nv.filter((n) => n.name.startsWith('Ramo marginal')).length).toBe(2);
    const mm = nv.find((n) => n.name.startsWith('Ramo marginal mandibular dta'))!;
    for (const p of mm.points) expect(p[0]).toBeLessThan(0); // lado direito (x < 0 em LPS)
  });
});
