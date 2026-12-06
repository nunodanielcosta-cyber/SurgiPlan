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
