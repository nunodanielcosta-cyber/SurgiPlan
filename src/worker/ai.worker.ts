/// <reference lib="webworker" />
/**
 * Worker de inferência: ONNX Runtime Web (WebGPU quando disponível, senão WebAssembly multi-thread).
 */
// versão sem bundle: os threads WebAssembly carregam o módulo .mjs pelo seu próprio URL
import * as ort from '../../node_modules/onnxruntime-web/dist/ort.webgpu.min.mjs';
import wasmUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm?url';
import mjsUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.mjs?url';
import type { ModelManifest } from '../ai/manifest';
import { slidingWindow } from '../ai/sliding';

export type AiRequest =
  | { type: 'load'; model: ArrayBuffer; manifest: ModelManifest; backend: 'auto' | 'webgpu' | 'wasm' }
  | { type: 'infer'; input: Float32Array; dims: [number, number, number] }
  | { type: 'cancel' };

export type AiResponse =
  | { type: 'loaded'; backend: string }
  | { type: 'progress'; done: number; total: number; seconds: number }
  | { type: 'result'; labels: Uint8Array; seconds: number }
  | { type: 'error'; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: mjsUrl } as any;
// multi-thread só com isolamento de origem (cabeçalhos COOP/COEP)
ort.env.wasm.numThreads = (self as any).crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 4) : 1;

let session: ort.InferenceSession | null = null;
let manifest: ModelManifest | null = null;
let cancelled = false;

const post = (m: AiResponse, t: Transferable[] = []) => ctx.postMessage(m, t);

/** Espelha um tensor (C, z, y, x) nos eixos espaciais dados (0 = z, 1 = y, 2 = x). */
function flip(a: Float32Array, p: [number, number, number], axes: number[], C: number): Float32Array {
  const [pz, py, px] = p;
  const out = new Float32Array(a.length);
  const fz = axes.includes(0), fy = axes.includes(1), fx = axes.includes(2);
  const n = pz * py * px;
  for (let c = 0; c < C; c++)
    for (let z = 0; z < pz; z++)
      for (let y = 0; y < py; y++) {
        const src = c * n + (z * py + y) * px;
        const dst = c * n + ((fz ? pz - 1 - z : z) * py + (fy ? py - 1 - y : y)) * px;
        if (fx) for (let x = 0; x < px; x++) out[dst + px - 1 - x] = a[src + x];
        else out.set(a.subarray(src, src + px), dst);
      }
  return out;
}

ctx.onmessage = async (ev: MessageEvent<AiRequest>) => {
  const req = ev.data;
  try {
    if (req.type === 'cancel') {
      cancelled = true;
      return;
    }
    if (req.type === 'load') {
      manifest = req.manifest;
      await session?.release();
      session = null;
      const order: string[] =
        req.backend === 'wasm' ? ['wasm'] : req.backend === 'webgpu' ? ['webgpu'] : 'gpu' in navigator ? ['webgpu', 'wasm'] : ['wasm'];
      let used = '';
      for (const ep of order) {
        try {
          session = await ort.InferenceSession.create(new Uint8Array(req.model), { executionProviders: [ep], graphOptimizationLevel: 'all' });
          used = ep;
          break;
        } catch (e) {
          if (ep === order[order.length - 1]) throw e;
        }
      }
      const nt = ort.env.wasm.numThreads ?? 1;
      post({ type: 'loaded', backend: used === 'wasm' ? `WebAssembly (${nt} thread${nt > 1 ? 's' : ''})` : 'WebGPU' });
      return;
    }
    if (req.type === 'infer') {
      if (!session || !manifest) throw new Error('Modelo não carregado.');
      cancelled = false;
      const m = manifest;
      const s = session;
      const t0 = performance.now();
      const labels = await slidingWindow(req.input, req.dims, {
        patch: m.patchSize,
        stepFraction: m.stepFraction,
        numClasses: Object.keys(m.classes).length + 1,
        predict: async (patch) => {
          const run = async (x: Float32Array) => {
            const r = await s.run({ [m.inputName]: new ort.Tensor('float32', x, [1, 1, ...m.patchSize]) });
            const out = r[m.outputName];
            const data = (await out.getData()) as Float32Array;
            out.dispose?.();
            return data;
          };
          const axes = m.mirrorAxes ?? [];
          if (!axes.length) return run(patch);
          // TTA do nnU-Net: média das logits sobre todas as combinações de espelhamento
          const combos: number[][] = [[]];
          for (const a of axes) for (const c of combos.slice()) combos.push([...c, a]);
          const C = Object.keys(m.classes).length + 1;
          let acc: Float32Array | null = null;
          for (const c of combos) {
            const out = c.length ? flip(await run(flip(patch, m.patchSize, c, 1)), m.patchSize, c, C) : await run(patch);
            if (!acc) acc = out.slice();
            else for (let i = 0; i < acc.length; i++) acc[i] += out[i];
          }
          for (let i = 0; i < acc!.length; i++) acc![i] /= combos.length;
          return acc!;
        },
        onProgress: (done, total) => post({ type: 'progress', done, total, seconds: (performance.now() - t0) / 1000 }),
        shouldStop: () => cancelled,
      });
      post({ type: 'result', labels, seconds: (performance.now() - t0) / 1000 }, [labels.buffer]);
    }
  } catch (e) {
    post({ type: 'error', message: (e as Error).message ?? String(e) });
  }
};
