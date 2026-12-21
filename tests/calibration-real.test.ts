/**
 * Calibração em TAC reais (opcional; ignorado sem dados). Mostra os valores medidos para comparar com a realidade.
 *   SURGIPLAN_LEG_DICOM  pasta com uma angio-TC da perna → fíbula, diâmetro, perfurantes
 *   SURGIPLAN_RT_DICOM   pasta com TAC + RTSTRUCT e/ou DICOM SEG → estruturas importadas (voxels, avisos)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildVolumeFromSlices, parseDicomFile, type DicomSlice } from '../src/core/dicom';
import { analyzeLegCT } from '../src/core/fibulaCT';
import { dicomKind, parseSegmentationObject } from '../src/core/dicomImport';

function files(dir: string): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else {
      const b = readFileSync(p);
      out.push(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
    }
  }
  return out;
}

async function loadCT(bufs: ArrayBuffer[]) {
  const slices: DicomSlice[] = [];
  for (const b of bufs) {
    try {
      slices.push(...(await parseDicomFile(b)));
    } catch {
      /* não imagem */
    }
  }
  // série com mais cortes
  const by = new Map<string, DicomSlice[]>();
  for (const s of slices) {
    const k = s.seriesUID ?? '';
    if (!by.has(k)) by.set(k, []);
    by.get(k)!.push(s);
  }
  const main = [...by.values()].sort((a, b) => b.length - a.length)[0];
  return buildVolumeFromSlices(main, 16e6);
}

const LEG = process.env.SURGIPLAN_LEG_DICOM, RT = process.env.SURGIPLAN_RT_DICOM;

describe.skipIf(!LEG)('calibração: fíbula na TAC real da perna', () => {
  it('mede a fíbula e as perfurantes', async () => {
    const vol = await loadCT(files(LEG!));
    const r = analyzeLegCT(vol);
    console.log(JSON.stringify({ side: r.side, lengthMm: r.lengthMm, truncated: r.truncated, usable: r.usable, diam: r.diam, contrast: r.contrast, perforators: r.perforators.map((p) => ({ fromHeadMm: Math.round(p.fromHeadMm), toSkinMm: Math.round(p.toSkinMm) })), notes: r.notes }, null, 1));
    expect(r.lengthMm).toBeGreaterThan(100);
    expect(r.diam.mean).toBeGreaterThan(8);
    expect(r.diam.mean).toBeLessThan(25);
  }, 600000);
});

describe.skipIf(!RT)('calibração: RTSTRUCT/SEG reais', () => {
  it('importa as estruturas', async () => {
    const bufs = files(RT!);
    const vol = await loadCT(bufs);
    let n = 0;
    for (const b of bufs) {
      const k = dicomKind(b);
      if (k !== 'RTSTRUCT' && k !== 'SEG') continue;
      const r = parseSegmentationObject(b, vol);
      n += r.structures.length;
      console.log(k, r.structures.map((s) => `${s.name}: ${s.voxels.length} voxels`).join('; '), r.warnings.join(' '));
    }
    expect(n).toBeGreaterThan(0);
  }, 600000);
});

/**
 * Modelo anatómico do pescoço numa TAC cervical real, SEM IA (só osso/ar/HU):
 *   SURGIPLAN_HN_DICOM  pasta(s) separadas por «,» com TAC cervicais
 *   SURGIPLAN_HN_OUT    (opcional) pasta para gravar cortes + pontos (JSON) para inspeção visual
 * Mede o erro da carótida comum do modelo contra o lúmen contrastado mais medial (HU 150–600) no mesmo corte.
 */
const HN = process.env.SURGIPLAN_HN_DICOM;
describe.skipIf(!HN)('calibração: detalhe sub-voxel das malhas em TAC reais', () => {
  it('os vértices do osso e do corpo ficam na fronteira de intensidade', async () => {
    const { meshLabel, meshBody } = await import('../src/core/meshing');
    const { refineToIso, trilinear } = await import('../src/core/meshRefine');
    const { segment, defaultSegParams } = await import('../src/core/segmentation');
    for (const dir of HN!.split(',')) {
      const vol = await loadCT(files(dir));
      const p = defaultSegParams(vol);
      const seg = segment(vol, p);
      for (const [name, mesh, iso] of [
        ['osso', meshLabel(seg.labels, vol.dims, vol.spacing, vol.origin, [4], 1), p.boneThreshold],
        ['corpo', meshBody(seg.labels, vol.dims, vol.spacing, vol.origin, 1).mesh, p.bodyThreshold],
      ] as const) {
        // fidelidade: |HU no vértice − limiar| (mediana), antes e depois
        const fid = (m: typeof mesh) => {
          const e: number[] = [];
          for (let v = 0; v < m.positions.length / 3; v += 7) {
            const h = trilinear(vol, m.positions[3 * v], m.positions[3 * v + 1], m.positions[3 * v + 2]);
            if (Number.isFinite(h)) e.push(Math.abs(h - iso));
          }
          e.sort((a, b) => a - b);
          return e[Math.floor(e.length / 2)];
        };
        const t0 = performance.now();
        const r = refineToIso(mesh, vol, { iso });
        const ms = performance.now() - t0;
        const a = fid(mesh), b = fid(r.mesh);
        console.log(`${dir.split('/').slice(-2).join('/')} ${name}: ${r.stats.moved}/${r.stats.total} vértices (${(100 * r.stats.moved / r.stats.total).toFixed(0)} %), desvio ${r.stats.meanShiftMm.toFixed(2)} mm, |HU−limiar| mediana ${a.toFixed(0)} → ${b.toFixed(0)}, ${ms.toFixed(0)} ms`);
        expect(b).toBeLessThan(a);
      }
    }
  }, 900000);
});

describe.skipIf(!HN)('calibração: modelo do pescoço em TAC reais', () => {
  it('marcos sem IA e erro da carótida', async () => {
    const { segment, defaultSegParams } = await import('../src/core/segmentation');
    const { estimateMidX } = await import('../src/core/edits');
    const { buildNeckModel } = await import('../src/core/neckAtlas');
    const { carotidLumenError } = await import('../src/core/neckModelPlus');
    const { writeFileSync, mkdirSync } = await import('node:fs');
    const counts: number[] = [];
    (globalThis as { __NA_DEBUG?: boolean }).__NA_DEBUG = true;
    for (const [n, dir] of HN!.split(',').entries()) {
      const vol = await loadCT(files(dir));
      const seg = segment(vol, defaultSegParams(vol));
      const midX = estimateMidX({ labels: seg.labels, depth: seg.depth, dims: vol.dims, spacing: vol.spacing, origin: vol.origin });
      const m = buildNeckModel({ vol, labels: seg.labels, structs: null, names: new Map(), midX, hu: vol.data });
      const err = carotidLumenError(m, vol, midX);
      console.log(`TAC ${n + 1}: ${vol.dims.join('×')} ${vol.spacing.map((x) => x.toFixed(2)).join('×')} midX ${midX.toFixed(0)}`);
      console.log(m.landmarks.map((l) => `${l.key}:${l.pos ? l.pos.map((x) => x.toFixed(0)).join(',') : '—'}${l.looMm !== undefined ? '(' + l.looMm.toFixed(0) + ')' : ''} ${l.how ?? ''}`).join('\n'));
      console.log('variantes', m.variants.map((v) => `${v.id}:${v.status}`).join(' '), '| LOO', m.looMeanMm?.toFixed(1));
      console.log('linguofacial:', m.variants.find((v) => v.id === 'linguofacial')?.detail, '| bif', m.variants.filter((v) => v.id.startsWith('bif')).map((v) => v.detail + JSON.stringify(v.pos?.map(Math.round))).join(' '), '| sta', JSON.stringify(m.structures.find((x) => x.id === 'sta:R')?.pts?.[0]?.map(Math.round)));
      for (const side of ['R', 'L'] as const) {
        const e = err?.[side], sg = m.structures.find((st) => st.id === `cca:${side}`)?.sigmaMm;
        if (e && sg) console.log(`incerteza cca:${side}: σ ${sg.toFixed(1)} mm vs erro mediano ${e.medianMm.toFixed(1)} mm`);
        // calibrada: o erro mediano medido não pode ultrapassar 1,5 σ (nem σ ser > 3× o erro)
        if (e && sg && e.n >= 5) { expect(e.medianMm).toBeLessThan(1.5 * sg); expect(sg).toBeLessThan(3 * e.medianMm + 5); }
      }
      console.log('carótida', JSON.stringify(err));
      const out = process.env.SURGIPLAN_HN_OUT;
      if (out) {
        mkdirSync(out, { recursive: true });
        const [nx, ny, nz] = vol.dims;
        const L = (k: string) => m.landmarks.find((l) => l.key === k)?.pos;
        const ax = (z: number) => {
          const k = Math.max(0, Math.min(nz - 1, Math.round((z - vol.origin[2]) / vol.spacing[2])));
          return Array.from(vol.data.subarray(k * nx * ny, (k + 1) * nx * ny));
        };
        const iM = Math.round((midX - vol.origin[0]) / vol.spacing[0]);
        const sag: number[] = [];
        for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) sag.push(vol.data[iM + nx * (j + ny * k)]);
        const pick = (id: string) => m.structures.find((s) => s.id === id)?.pts ?? [];
        writeFileSync(`${out}/hn${n + 1}.json`, JSON.stringify({
          dims: vol.dims, spacing: vol.spacing, origin: vol.origin, midX,
          landmarks: m.landmarks.filter((l) => l.pos).map((l) => ({ key: l.key, p: l.pos })),
          axHy: L('Hy') ? { z: L('Hy')![2], d: ax(L('Hy')![2]) } : null,
          axCr: L('Cr') ? { z: L('Cr')![2] - 15, d: ax(L('Cr')![2] - 15) } : null,
          axBa: (() => { const p = m.variants.find((v) => v.id === 'bif:R')?.pos; return p ? { z: p[2] + 8, d: ax(p[2] + 8), p: [p[0], p[1], p[2] + 8] } : null; })(),
          axBb: (() => { const p = m.variants.find((v) => v.id === 'bif:R')?.pos; return p ? { z: p[2] - 6, d: ax(p[2] - 6), p: [p[0], p[1], p[2] - 6] } : null; })(),
          axLu: (() => { const p = (m.variants.find((v) => v.id === 'lusoria') as { pos?: number[] })?.pos; return p ? { z: p[2], d: ax(p[2]), p } : null; })(),
          sag,
          lines: Object.fromEntries(['cca:R', 'cca:L', 'ijv:R', 'ijv:L', 'vagus:R', 'vagus:L', 'rln:R', 'rln:L', 'thy:R', 'thy:L'].map((id) => [id, pick(id)])),
          err,
        }));
      }
      counts.push(m.landmarks.filter((l) => l.pos).length);
    }
    for (const c of counts) expect(c).toBeGreaterThan(8);
  }, 1200000);
});
