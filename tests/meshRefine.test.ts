import { describe, expect, it } from 'vitest';
import { meshLabel } from '../src/core/meshing';
import { RefineCache, contrastIso, refineToIso, subdivideCurved } from '../src/core/meshRefine';
import type { Dims, Vec3 } from '../src/core/volume';

/** TAC sintética com volume parcial (4³ subamostras por voxel): osso 1000 HU, tecido 0 HU. */
function synth(dims: Dims, sp: number, inside: (x: number, y: number, z: number) => boolean) {
  const [nx, ny, nz] = dims;
  const hu = new Float32Array(nx * ny * nz), lab = new Uint8Array(nx * ny * nz);
  const origin: Vec3 = [-(nx - 1) * sp / 2, -(ny - 1) * sp / 2, -(nz - 1) * sp / 2];
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        let n = 0;
        for (let a = 0; a < 4; a++)
          for (let b = 0; b < 4; b++)
            for (let c = 0; c < 4; c++)
              if (inside(origin[0] + (i + (a + 0.5) / 4 - 0.5) * sp, origin[1] + (j + (b + 0.5) / 4 - 0.5) * sp, origin[2] + (k + (c + 0.5) / 4 - 0.5) * sp)) n++;
        const id = i + nx * (j + ny * k);
        hu[id] = (1000 * n) / 64;
        lab[id] = hu[id] >= 250 ? 4 : 3; // segmentação por limiar, como na app
      }
  return { hu, lab, origin, spacing: [sp, sp, sp] as Vec3, dims };
}

describe('detalhe sub-voxel das malhas (projeção na fronteira de intensidade)', () => {
  it('esfera grande: continua exata (não piora o que já estava bem)', () => {
    const R = 9.3, s = synth([24, 24, 24], 1.5, (x, y, z) => x * x + y * y + z * z <= R * R);
    const base = meshLabel(s.lab, s.dims, s.spacing, s.origin, [4], 1);
    const ref = refineToIso(base, { data: s.hu, dims: s.dims, spacing: s.spacing, origin: s.origin }, { iso: 500 }).mesh;
    const err = (m: typeof base) => {
      let e = 0, b = 0;
      const n = m.positions.length / 3;
      for (let v = 0; v < n; v++) {
        const d = Math.hypot(m.positions[3 * v], m.positions[3 * v + 1], m.positions[3 * v + 2]) - R;
        e += Math.abs(d);
        b += d;
      }
      return { mae: e / n, bias: b / n };
    };
    const e0 = err(base), e1 = err(ref);
    console.log('esfera: antes', e0, 'depois', e1);
    expect(e1.mae).toBeLessThan(0.1);
    expect(Math.abs(e1.bias)).toBeLessThan(0.1);
  });

  it('placa fina de 2 mm (voxel 1,5 mm): a espessura é recuperada', () => {
    const s = synth([20, 20, 20], 1.5, (_x, _y, z) => Math.abs(z - 0.3) <= 1);
    const base = meshLabel(s.lab, s.dims, s.spacing, s.origin, [4], 1);
    const ref = refineToIso(base, { data: s.hu, dims: s.dims, spacing: s.spacing, origin: s.origin }, { iso: 500 }).mesh;
    const thick = (m: typeof base) => {
      let top = 0, nt = 0, bot = 0, nb = 0;
      for (let v = 0; v < m.positions.length / 3; v++) {
        const x = m.positions[3 * v], y = m.positions[3 * v + 1], z = m.positions[3 * v + 2];
        if (Math.abs(x) > 6 || Math.abs(y) > 6) continue;
        if (z > 0.3) (top += z), nt++;
        else (bot += z), nb++;
      }
      return top / nt - bot / nb;
    };
    const t0 = thick(base), t1 = thick(ref);
    console.log('placa: espessura antes', t0.toFixed(2), 'depois', t1.toFixed(2));
    expect(Math.abs(t1 - 2)).toBeLessThan(0.25);
    expect(Math.abs(t1 - 2)).toBeLessThan(Math.abs(t0 - 2));
  });

  it('bastão ósseo fino (Ø 2,4 mm, voxel 1,5 mm): o diâmetro é recuperado', () => {
    const r0 = 1.2, s = synth([16, 16, 24], 1.5, (x, y) => (x - 0.2) ** 2 + (y + 0.4) ** 2 <= r0 * r0);
    const base = meshLabel(s.lab, s.dims, s.spacing, s.origin, [4], 1);
    const ref = refineToIso(base, { data: s.hu, dims: s.dims, spacing: s.spacing, origin: s.origin }, { iso: 500 }).mesh;
    const rad = (m: typeof base) => {
      let sum = 0, n = 0;
      for (let v = 0; v < m.positions.length / 3; v++) {
        if (Math.abs(m.positions[3 * v + 2]) > 8) continue;
        sum += Math.hypot(m.positions[3 * v] - 0.2, m.positions[3 * v + 1] + 0.4);
        n++;
      }
      return sum / n;
    };
    const a = rad(base), b = rad(ref);
    console.log('bastão: raio antes', a.toFixed(2), 'depois', b.toFixed(2), 'real', r0);
    expect(Math.abs(b - r0)).toBeLessThan(Math.abs(a - r0));
    expect(Math.abs(b - r0)).toBeLessThan(0.3);
  });

  it('parede de ressecção (a TAC continua com osso) não é puxada de volta', () => {
    const s = synth([20, 20, 20], 1.5, (x, y, z) => x * x + y * y + z * z <= 81);
    // ressecção simulada: metade x > 0 retirada das etiquetas, a intensidade fica
    for (let k = 0; k < 20; k++) for (let j = 0; j < 20; j++) for (let i = 10; i < 20; i++) s.lab[i + 20 * (j + 20 * k)] = 0;
    const base = meshLabel(s.lab, s.dims, s.spacing, s.origin, [4], 1);
    const r = refineToIso(base, { data: s.hu, dims: s.dims, spacing: s.spacing, origin: s.origin }, { iso: 500 });
    let maxX = -Infinity;
    for (let v = 0; v < r.mesh.positions.length / 3; v++) {
      const x = r.mesh.positions[3 * v], y = r.mesh.positions[3 * v + 1], z = r.mesh.positions[3 * v + 2];
      if (Math.hypot(y, z) < 5) maxX = Math.max(maxX, x);
    }
    let maxX0 = -Infinity;
    for (let v = 0; v < base.positions.length / 3; v++) if (Math.hypot(base.positions[3 * v + 1], base.positions[3 * v + 2]) < 5) maxX0 = Math.max(maxX0, base.positions[3 * v]);
    expect(Math.abs(maxX - maxX0)).toBeLessThan(0.3);
  });

  it('vaso com contraste: limiar próprio e diâmetro corrigido', () => {
    // vaso Ø 6 mm a 350 HU em tecido a 40 HU; segmentação (IA) 1 voxel mais larga
    const r0 = 3, sp = 1, n = 24;
    const s = synth([n, n, n], sp, (x, y) => x * x + y * y <= r0 * r0);
    for (let i = 0; i < s.hu.length; i++) s.hu[i] = 40 + (s.hu[i] / 1000) * 310;
    const lab = new Uint8Array(s.hu.length);
    for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = s.origin[0] + i * sp, y = s.origin[1] + j * sp;
      if (x * x + y * y <= (r0 + 1) ** 2) lab[i + n * (j + n * k)] = 7;
    }
    const iso = contrastIso(s.hu, lab, s.dims, 7)!;
    expect(iso).toBeGreaterThan(150);
    expect(iso).toBeLessThan(260);
    const base = meshLabel(lab, s.dims, s.spacing, s.origin, [7], 0.8);
    const ref = refineToIso(base, { data: s.hu, dims: s.dims, spacing: s.spacing, origin: s.origin }, { iso, maxShiftVox: 2 }).mesh;
    const rad = (m: typeof base) => {
      let a = 0, c = 0;
      for (let v = 0; v < m.positions.length / 3; v++) if (Math.abs(m.positions[3 * v + 2]) < 6) (a += Math.hypot(m.positions[3 * v], m.positions[3 * v + 1])), c++;
      return a / c;
    };
    console.log('vaso: limiar', iso.toFixed(0), 'raio antes', rad(base).toFixed(2), 'depois', rad(ref).toFixed(2), 'real', r0);
    expect(Math.abs(rad(ref) - r0)).toBeLessThan(0.4);
    expect(Math.abs(rad(ref) - r0)).toBeLessThan(Math.abs(rad(base) - r0));
    // sem contraste: sem limiar
    const flat = new Float32Array(s.hu.length).fill(40);
    expect(contrastIso(flat, lab, s.dims, 7)).toBeNull();
  });

  it('subdivisão adaptativa: menos erro de faceta nas zonas curvas, malha fechada', () => {
    const R = 2.8, s = synth([14, 14, 14], 1.5, (x, y, z) => x * x + y * y + z * z <= R * R);
    const g = { data: s.hu, dims: s.dims, spacing: s.spacing, origin: s.origin };
    const base = refineToIso(meshLabel(s.lab, s.dims, s.spacing, s.origin, [4], 1), g, { iso: 500 }).mesh;
    const sub = subdivideCurved(base, { minEdgeMm: 0.75 });
    const ref1 = refineToIso(sub.mesh, g, { iso: 500 }).mesh;
    const sub2 = subdivideCurved(ref1, { minEdgeMm: 0.75, minAngleDeg: 15 });
    const ref = refineToIso(sub2.mesh, g, { iso: 500 }).mesh;
    const vtx = (m: typeof base) => { let e = 0; for (let v = 0; v < m.positions.length / 3; v++) e += Math.abs(Math.hypot(m.positions[3 * v], m.positions[3 * v + 1], m.positions[3 * v + 2]) - R); return e / (m.positions.length / 3); };
    console.log('vértices: erro', vtx(base).toFixed(3), vtx(ref1).toFixed(3), vtx(ref).toFixed(3), '| 1 nível', facet(ref1).toFixed(3));
    // erro de faceta: centro de cada triângulo vs esfera real
    function facet(m: typeof base) {
      let e = 0;
      const n = m.indices.length / 3;
      for (let t = 0; t < m.indices.length; t += 3) {
        let x = 0, y = 0, z = 0;
        for (let q = 0; q < 3; q++) (x += m.positions[3 * m.indices[t + q]]), (y += m.positions[3 * m.indices[t + q] + 1]), (z += m.positions[3 * m.indices[t + q] + 2]);
        e += Math.abs(Math.hypot(x / 3, y / 3, z / 3) - R);
      }
      return e / n;
    }
    const closed = (m: typeof base) => {
      const c = new Map<string, number>();
      for (let t = 0; t < m.indices.length; t += 3)
        for (let e = 0; e < 3; e++) {
          const a = m.indices[t + e], b = m.indices[t + ((e + 1) % 3)];
          const k = a < b ? `${a},${b}` : `${b},${a}`;
          c.set(k, (c.get(k) ?? 0) + 1);
        }
      return [...c.values()].every((x) => x === 2);
    };
    const f0 = facet(base), f1 = facet(ref);
    console.log('subdivisão: vértices', base.positions.length / 3, '→', ref.positions.length / 3, '| erro de faceta', f0.toFixed(3), '→', f1.toFixed(3));
    expect(sub.added).toBeGreaterThan(0);
    // etiquetas por vértice (cores do corpo) propagadas aos vértices novos
    const vl = new Uint8Array(base.positions.length / 3).map((_, i) => 1 + (i % 3));
    const sl = subdivideCurved(base, { minEdgeMm: 0.75, vertexLabels: vl });
    expect(sl.vertexLabels!.length).toBe(sl.mesh.positions.length / 3);
    expect([...sl.vertexLabels!.subarray(vl.length)].every((x) => x >= 1 && x <= 3)).toBe(true);
    expect([...sl.vertexLabels!.subarray(0, vl.length)]).toEqual([...vl]);
    expect(closed(base)).toBe(true);
    expect(closed(ref)).toBe(true);
    // o excesso do erro de faceta sobre o erro dos vértices (a parte devida às facetas planas) cai para < 50 %
    expect(f1 - vtx(ref)).toBeLessThan(0.5 * (f0 - vtx(base)));
    expect(f1).toBeLessThan(f0);
    // superfície plana: nada a dividir
    const flat = synth([12, 12, 12], 1.5, (_x, _y, z) => z <= 0.4);
    const fm = meshLabel(flat.lab, flat.dims, flat.spacing, flat.origin, [4], 1);
    const fs = subdivideCurved(fm, { minEdgeMm: 0.75 });
    // no centro da face plana (longe dos bordos da caixa, que são curvos) não aparecem vértices novos
    let central = 0;
    for (let v = fm.positions.length / 3; v < fs.mesh.positions.length / 3; v++)
      if (Math.abs(fs.mesh.positions[3 * v]) < 4 && Math.abs(fs.mesh.positions[3 * v + 1]) < 4) central++;
    expect(central).toBe(0);
  });

  it('memória: depois de uma edição local só os vértices perto do corte são procurados, resultado igual', () => {
    // bloco ósseo 24×24×10 mm; a edição remove um canto (osteotomia)
    const s = synth([28, 28, 14], 1.25, (x, y, z) => Math.abs(x) < 12 && Math.abs(y) < 12 && Math.abs(z) < 5);
    const g = { data: s.hu, dims: s.dims, spacing: s.spacing, origin: s.origin };
    const cache = new RefineCache();
    const m0 = meshLabel(s.lab, s.dims, s.spacing, s.origin, [4], 1);
    const r0 = refineToIso(m0, g, { iso: 500, cache });
    expect(r0.stats.reused).toBe(0);
    // mesma malha outra vez: tudo reaproveitado
    expect(refineToIso(m0, g, { iso: 500, cache }).stats.reused).toBe(r0.stats.total);
    // osteotomia num canto: remove osso (etiqueta e intensidade)
    const [nx, ny] = s.dims;
    for (let z = 0; z < s.dims[2]; z++)
      for (let y = 20; y < ny; y++)
        for (let x = 20; x < nx; x++) {
          const i = x + nx * (y + ny * z);
          s.lab[i] = 3;
          s.hu[i] = 0;
        }
    const m1 = meshLabel(s.lab, s.dims, s.spacing, s.origin, [4], 1);
    const withC = refineToIso(m1, g, { iso: 500, cache });
    const without = refineToIso(m1, g, { iso: 500 });
    console.log('memória: reaproveitados', withC.stats.reused, 'de', withC.stats.total);
    expect(withC.stats.reused!).toBeGreaterThan(0.4 * withC.stats.total);
    expect(withC.stats.reused!).toBeLessThan(withC.stats.total);
    let maxd = 0;
    for (let q = 0; q < without.mesh.positions.length; q++) maxd = Math.max(maxd, Math.abs(without.mesh.positions[q] - withC.mesh.positions[q]));
    expect(maxd).toBeLessThan(1e-5);
  });
});
