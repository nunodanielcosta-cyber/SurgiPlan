/** Diagnóstico do relatório de via aérea numa TAC real (opcional). SURGIPLAN_AI_MODEL, SURGIPLAN_AI_DICOM, SURGIPLAN_AI_OUT */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import * as ort from 'onnxruntime-web';
import { buildVolumeFromSlices, makeSeriesSampler, parseDicomSlice, type DicomSlice } from '../src/core/dicom';
import { BUILTIN_MODELS } from '../src/ai/manifest';
import { labelAt, makeModelGrid, sampleToGrid } from '../src/ai/preprocess';
import { normalize, slidingWindow } from '../src/ai/sliding';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { prettyName } from '../src/core/structures';
import { airwayReport } from '../src/core/airway';
import { estimateMidX } from '../src/core/edits';

const MODEL = process.env.SURGIPLAN_AI_MODEL, DICOM = process.env.SURGIPLAN_AI_DICOM, OUT = process.env.SURGIPLAN_AI_OUT;
describe.skipIf(!MODEL || !DICOM || !OUT)('via aérea em TAC real', () => {
  it('relatório', async () => {
    const slices: DicomSlice[] = [];
    for (const f of readdirSync(DICOM!)) {
      const b = readFileSync(join(DICOM!, f));
      const s = await parseDicomSlice(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
      if (s) slices.push(s);
    }
    const vol = buildVolumeFromSlices(slices, 14e6);
    const seg = segment(vol, defaultSegParams(vol));
    const m = BUILTIN_MODELS.find((x) => x.id === 'headneck_bones_vessels')!;
    const lo: [number, number, number] = [-60, -80, -640], hi: [number, number, number] = [90, 70, -500];
    const g = makeModelGrid(lo, hi, m.spacing);
    const cache = join(OUT!, 'hbv-labels.u8');
    let labels: Uint8Array;
    if (existsSync(cache)) labels = new Uint8Array(readFileSync(cache));
    else {
      const probe = makeSeriesSampler(slices);
      const sm = makeSeriesSampler(slices, { cubicInPlane: true, nearestBetweenSlices: probe.sliceSpacing / probe.native > 3 });
      const input = sampleToGrid(g, sm.sample);
      normalize(input, m.normalization);
      ort.env.wasm.numThreads = 4;
      const sess = await ort.InferenceSession.create(readFileSync(MODEL!), { executionProviders: ['wasm'] });
      labels = await slidingWindow(input, g.dims, {
        patch: m.patchSize, stepFraction: m.stepFraction, numClasses: 13,
        predict: async (p) => (await sess.run({ input: new ort.Tensor('float32', p, [1, 1, ...m.patchSize]) })).logits.data as Float32Array,
      });
      writeFileSync(cache, labels);
    }
    const structs = new Uint8Array(vol.data.length);
    const names = new Map<number, string>();
    for (const [c, n] of Object.entries(m.classes)) names.set(Number(c), prettyName(n).name);
    const [nx, ny, nz] = vol.dims;
    let p = 0;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, p++)
      structs[p] = labelAt(g, labels, vol.origin[0] + i * vol.spacing[0], vol.origin[1] + j * vol.spacing[1], vol.origin[2] + k * vol.spacing[2]);
    const midX = estimateMidX({ labels: seg.labels, depth: seg.depth, dims: vol.dims, spacing: vol.spacing, origin: vol.origin });
    const r = airwayReport(vol, seg.labels, structs, names, midX);
    console.log('spacing', vol.spacing[0].toFixed(2), 'midX', midX.toFixed(1), 'landmarks', JSON.stringify(r.landmarks));
    console.log('range', r.zBottom, r.zTop, 'missing', r.missing);
    for (const s of r.profile.filter((_, i) => i % 3 === 0)) console.log(`z ${s.z.toFixed(0)} area ${s.areaMm2.toFixed(0)} T ${s.transverseMm.toFixed(0)} AP ${s.apMm.toFixed(0)}`);
    console.log('alerts', r.alerts, 'subglottic', r.subglottic, 'crico', r.cricothyroid);
  }, 3_600_000);
});
