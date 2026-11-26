/**
 * Validação com modelo e TAC reais (opcional, lento). Executar com:
 *   SURGIPLAN_AI_MODEL=<model.onnx> SURGIPLAN_AI_DICOM=<pasta> SURGIPLAN_AI_OUT=<pasta> \
 *   SURGIPLAN_AI_CENTER="x,y,z" npx vitest run tests/ai-real.test.ts
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as ort from 'onnxruntime-web';
import { parseDicomSlice, makeSeriesSampler, type DicomSlice } from '../src/core/dicom';
import { BUILTIN_MODELS } from '../src/ai/manifest';
import { makeModelGrid, sampleToGrid } from '../src/ai/preprocess';
import { normalize, slidingWindow, windowCount } from '../src/ai/sliding';

const MODEL = process.env.SURGIPLAN_AI_MODEL;
const DICOM = process.env.SURGIPLAN_AI_DICOM;
const OUT = process.env.SURGIPLAN_AI_OUT;

describe.skipIf(!MODEL || !DICOM || !OUT)('IA com modelo real', () => {
  it('segmenta a ROI do pescoço', async () => {
    const m = BUILTIN_MODELS.find((x) => x.id === (process.env.SURGIPLAN_AI_ID ?? 'headneck_bones_vessels'))!;
    const slices: DicomSlice[] = [];
    for (const f of readdirSync(DICOM!)) {
      const b = readFileSync(join(DICOM!, f));
      const s = await parseDicomSlice(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
      if (s) slices.push(s);
    }
    const probe = makeSeriesSampler(slices);
    const mode = process.env.SURGIPLAN_AI_INTERP ?? 'nnunet';
    const sm = mode === 'nnunet' ? makeSeriesSampler(slices, { cubicInPlane: true, nearestBetweenSlices: probe.sliceSpacing / probe.native > 3 }) : probe;
    console.log('anisotropia', (probe.sliceSpacing / probe.native).toFixed(2), 'modo', mode);
    const [cx, cy, cz] = (process.env.SURGIPLAN_AI_CENTER ?? '0,0,0').split(',').map(Number);
    const half = (process.env.SURGIPLAN_AI_HALF ?? '75,70,50').split(',').map(Number);
    const g = makeModelGrid([cx - half[0], cy - half[1], cz - half[2]], [cx + half[0], cy + half[1], cz + half[2]], m.spacing);
    const input = sampleToGrid(g, sm.sample);
    normalize(input, m.normalization);
    writeFileSync(join(OUT!, 'input.f32'), Buffer.from(input.buffer));
    ort.env.wasm.numThreads = Number(process.env.SURGIPLAN_AI_THREADS ?? 4);
    const session = await ort.InferenceSession.create(readFileSync(MODEL!), { executionProviders: ['wasm'] });
    const nWin = windowCount(g.dims, m.patchSize, m.stepFraction);
    const t0 = Date.now();
    const labels = await slidingWindow(input, g.dims, {
      patch: m.patchSize,
      stepFraction: m.stepFraction,
      numClasses: Object.keys(m.classes).length + 1,
      predict: async (patch) => {
        const t = new ort.Tensor('float32', patch, [1, 1, ...m.patchSize]);
        const r = await session.run({ [m.inputName]: t });
        return r[m.outputName].data as Float32Array;
      },
      onProgress: (d, n) => console.log(`janela ${d}/${n} · ${((Date.now() - t0) / 1000).toFixed(0)} s`),
    });
    writeFileSync(join(OUT!, 'labels.u8'), Buffer.from(labels.buffer));
    writeFileSync(join(OUT!, 'grid.json'), JSON.stringify({ ...g, windows: nWin, seconds: (Date.now() - t0) / 1000 }));
    const counts = new Map<number, number>();
    for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1);
    console.log('classes', [...counts].sort((a, b) => a[0] - b[0]));
    expect(counts.size).toBeGreaterThan(3);
  }, 3_600_000);
});
