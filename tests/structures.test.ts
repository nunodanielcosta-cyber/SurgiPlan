import { describe, expect, it } from 'vitest';
import { makePhantomWithStructures, PHANTOM_STRUCTURES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { carveIncision, densifyOnSurface, raymarch, regionEdit, type EditContext } from '../src/core/edits';
import { LABEL_BONE, LABEL_FAT, LABEL_SKIN, LABEL_SOFT } from '../src/core/labels';
import { assessDiff, criticalDistance, prettyName, readNiftiToGrid, regionGrow, seedStats, type StructureDef } from '../src/core/structures';
import type { Vec3 } from '../src/core/volume';

/** NIfTI-1 mínimo (uint8, sform = escala + translação em RAS). */
function makeNifti(dims: [number, number, number], vox: number, originRAS: Vec3, data: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(352 + data.length);
  const dv = new DataView(buf);
  dv.setInt32(0, 348, true);
  dv.setInt16(40, 3, true);
  dv.setInt16(42, dims[0], true);
  dv.setInt16(44, dims[1], true);
  dv.setInt16(46, dims[2], true);
  dv.setInt16(48, 1, true);
  dv.setInt16(70, 2, true); // uint8
  dv.setInt16(72, 8, true);
  for (let i = 0; i < 4; i++) dv.setFloat32(76 + i * 4, i === 0 ? 1 : vox, true);
  dv.setFloat32(108, 352, true); // vox_offset
  dv.setFloat32(112, 1, true); // scl_slope
  dv.setInt16(252, 0, true); // qform_code
  dv.setInt16(254, 1, true); // sform_code
  const srow = [[vox, 0, 0, originRAS[0]], [0, vox, 0, originRAS[1]], [0, 0, vox, originRAS[2]]];
  srow.forEach((r, k) => r.forEach((v, c) => dv.setFloat32(280 + k * 16 + c * 4, v, true)));
  new Uint8Array(buf, 344, 4).set([0x6e, 0x2b, 0x31, 0]); // "n+1\0"
  new Uint8Array(buf, 352).set(data);
  return buf;
}

describe('estruturas', () => {
  const { volume: vol, structs } = makePhantomWithStructures(2.0);
  const seg = segment(vol, defaultSegParams(vol));
  const ctx: EditContext = { labels: seg.labels, depth: seg.depth, dims: vol.dims, spacing: vol.spacing, origin: vol.origin };
  const idx = (p: Vec3): Vec3 => [0, 1, 2].map((a) => Math.round((p[a] - vol.origin[a]) / vol.spacing[a])) as Vec3;
  const defs: StructureDef[] = PHANTOM_STRUCTURES.map((p, i) => ({
    id: i + 1, name: p.name, color: '#f00', visible: true, opacity: 1, critical: p.critical, marginMm: 5, source: 'teste',
  }));
  const critical = new Set(defs.filter((d) => d.critical).map((d) => d.id));
  const vv = vol.spacing[0] ** 3;

  it('crescimento de região recupera a carótida com contraste', () => {
    const seed = idx([-25, -7, -110]);
    const st = seedStats(vol, seed);
    expect(st.mean).toBeGreaterThan(150);
    const grown = regionGrow(vol, seed, { lo: st.mean - 40, hi: st.mean + 40, maxRadiusMm: 200 });
    let inside = 0;
    for (const i of grown) if (structs[i] === 2) inside++;
    let truth = 0;
    for (let i = 0; i < structs.length; i++) if (structs[i] === 2) truth++;
    expect(inside / grown.length).toBeGreaterThan(0.9); // precisão
    expect(inside / truth).toBeGreaterThan(0.6); // sensibilidade (volume parcial nas bordas)
  });

  it('ressecção profunda atinge a carótida e gera alerta; com proteção a carótida é preservada', () => {
    const pick = { pickable: new Set([1, 2, 3, 4, 5, 6]) };
    // região cervical lateral direita, sobre o eixo carotídeo
    const pts = ([[-45, -95], [-15, -95], [-15, -125], [-45, -125]] as [number, number][]).map(([x, z]) =>
      raymarch(ctx, [x, -300, z], [0, 1, 0], pick)!,
    );
    const cd = criticalDistance(structs, critical, vol.dims, vol.spacing, 40);
    const tissues = new Set([LABEL_SKIN, LABEL_FAT, LABEL_SOFT, LABEL_BONE]);
    const before = seg.labels.slice();
    const d1 = regionEdit(ctx, pts, { depth: 60, tissues, mode: 'remove' });
    const a1 = assessDiff(d1, structs, cd, defs, vv);
    expect(a1.some((a) => a.severity === 'lesão' && a.name.includes('carótida dta'))).toBe(true);
    seg.labels.set(before);

    const protect = new Uint8Array(structs.length);
    for (let i = 0; i < structs.length; i++) if (critical.has(structs[i])) protect[i] = 1;
    const d2 = regionEdit(ctx, pts, { depth: 60, tissues, mode: 'remove', protect });
    const a2 = assessDiff(d2, structs, cd, defs, vv);
    expect(a2.some((a) => a.severity === 'lesão')).toBe(false);
    expect(a2.some((a) => a.severity === 'margem')).toBe(true); // dissecção encostada aos vasos
    seg.labels.set(before);
  });

  it('incisão superficial longe dos vasos não gera alerta', () => {
    const pick = { pickable: new Set([1, 2, 3, 4, 5, 6]) };
    const a = raymarch(ctx, [-10, -300, 60], [0, 1, 0], pick)!;
    const b = raymarch(ctx, [10, -300, 60], [0, 1, 0], pick)!;
    const cd = criticalDistance(structs, critical, vol.dims, vol.spacing, 40);
    const before = seg.labels.slice();
    const d = carveIncision(ctx, densifyOnSurface(ctx, [a, b], 1, pick), { widthTop: 4, widthBottom: 1, depth: 4, stopAtBone: true });
    expect(assessDiff(d, structs, cd, defs, vv)).toHaveLength(0);
    seg.labels.set(before);
  });

  it('importa NIfTI (RAS) para a grelha LPS', () => {
    // máscara 20×20×20 a 2 mm, cubo central 10×10×10 → em RAS origem (-20,-20,-20)
    const n = 20;
    const m = new Uint8Array(n * n * n);
    for (let k = 5; k < 15; k++) for (let j = 5; j < 15; j++) for (let i = 5; i < 15; i++) m[i + n * (j + n * k)] = 1;
    const nii = makeNifti([n, n, n], 2, [-20, -20, -20], m);
    const grid = { dims: [40, 40, 40] as [number, number, number], spacing: [1, 1, 1] as Vec3, origin: [-20, -20, -20] as Vec3 };
    const r = readNiftiToGrid(nii, grid);
    expect(r.maxLabel).toBe(1);
    let count = 0;
    for (const v of r.values) if (v) count++;
    expect(count).toBeGreaterThan(7000); // 20 mm³ de lado → ~8000 voxels de 1 mm
    expect(count).toBeLessThan(9300);
    // centro do cubo (0,0,0) RAS = (0,0,0) LPS
    expect(r.values[20 + 40 * (20 + 40 * 20)]).toBe(1);
    // ponto RAS (+15, 0, 0) (fora) e LPS (−5,…) = RAS (+5) dentro
    expect(r.values[15 + 40 * (20 + 40 * 20)]).toBe(1);
  });

  it('nomes TotalSegmentator → português, críticas reconhecidas', () => {
    expect(prettyName('internal_carotid_artery_right.nii.gz')).toEqual({ name: 'Artéria carótida interna dta.', critical: true });
    expect(prettyName('parotid_gland_left.nii.gz')).toEqual({ name: 'Glândula parótida esq.', critical: false });
    expect(prettyName('vertebrae_C3.nii.gz').name).toBe('Vértebra C3');
  });
});

describe('nomes das novas estruturas', () => {
  it('traduz classes do TotalSegmentator e ToothFairy', () => {
    expect(prettyName('left_inferior_alveolar_canal')).toEqual({ name: 'Canal alveolar inferior (nervo) esq.', critical: true });
    expect(prettyName('sternocleidomastoid_right').name).toBe('Músculo esternocleidomastoideu dta.');
    expect(prettyName('mandible').name).toBe('Mandíbula');
    expect(prettyName('common_carotid_artery_left')).toEqual({ name: 'Artéria carótida comum esq.', critical: true });
    expect(prettyName('right_mandibular_incisive_canal_fdi104').name).toBe('Canal incisivo mandibular dta.');
  });
});
