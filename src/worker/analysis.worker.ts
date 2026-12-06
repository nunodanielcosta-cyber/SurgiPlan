/// <reference lib="webworker" />
/**
 * Processo de análises em segundo plano: corre as análises que percorrem o volume inteiro sem
 * bloquear a interface (importante em tablets). O volume e a TAC pós-operatória ficam em cache
 * aqui e só são reenviados quando mudam.
 */
import { ANALYSIS_TASKS, type AnalysisContext } from './analysisTasks';
import type { Volume } from '../core/volume';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let vol: Volume | null = null, volKey = -1;
let post: Float32Array | null = null, postKey = -1;

export interface AnalysisRequest {
  id: number;
  name: keyof typeof ANALYSIS_TASKS;
  args: unknown;
  volKey: number;
  vol?: Volume;
  postKey: number;
  post?: Float32Array | null;
  labels: Uint8Array;
  structs: Uint8Array | null;
  depth: Uint16Array | null;
  names: Map<number, string>;
  midX: number;
}

ctx.onmessage = (ev: MessageEvent<AnalysisRequest>) => {
  const r = ev.data;
  try {
    if (r.vol) { vol = r.vol; volKey = r.volKey; }
    if (r.post !== undefined) { post = r.post; postKey = r.postKey; }
    if (!vol || volKey !== r.volKey) throw new Error('volume em falta no processo de análise');
    const c: AnalysisContext = { vol, labels: r.labels, structs: r.structs, depth: r.depth, names: r.names, midX: r.midX, post: postKey === r.postKey ? post : null };
    const t0 = performance.now();
    const result = (ANALYSIS_TASKS[r.name] as (c: AnalysisContext, a: unknown) => unknown)(c, r.args);
    ctx.postMessage({ id: r.id, ok: true, result, ms: performance.now() - t0 });
  } catch (e) {
    ctx.postMessage({ id: r.id, ok: false, error: (e as Error).message });
  }
};
