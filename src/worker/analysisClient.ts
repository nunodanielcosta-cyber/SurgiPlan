/**
 * Cliente do processo de análises. Envia o volume só quando muda (identidade do objeto), copia as
 * etiquetas e estruturas (mudam com as edições) e cai para o processo principal se não houver workers.
 */
import type { AnalysisArgs, AnalysisContext, AnalysisName, AnalysisResult } from './analysisTasks';
import type { AnalysisRequest } from './analysis.worker';
import type { Volume } from '../core/volume';

export interface AnalysisSource {
  volume: () => Volume | null;
  labels: () => Uint8Array | null;
  structs: () => Uint8Array | null;
  depth: () => Uint16Array | null;
  names: () => Map<number, string>;
  midX: () => number;
  post?: () => Float32Array | null;
  onTime?: (name: string, ms: number, where: string) => void;
}

export class AnalysisClient {
  private worker: Worker | null = null;
  private failed = false;
  private seq = 0;
  private pending = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void }>();
  private keys = new WeakMap<object, number>();
  private nextKey = 1;
  private sentVol = -1;
  private sentPost = -2;
  /** duração da última análise por nome (ms), para o painel de desempenho */
  readonly timings = new Map<string, { ms: number; where: 'segundo plano' | 'principal' }>();

  constructor(private src: AnalysisSource) {}

  private key(o: object | null | undefined): number {
    if (!o) return 0;
    let k = this.keys.get(o);
    if (!k) this.keys.set(o, (k = this.nextKey++));
    return k;
  }

  private ensureWorker(): Worker | null {
    if (this.failed || typeof Worker === 'undefined') return null;
    if (this.worker) return this.worker;
    try {
      const w = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string; ms?: number }>) => {
        const p = this.pending.get(ev.data.id);
        if (!p) return;
        this.pending.delete(ev.data.id);
        if (ev.data.ok) p.resolve(ev.data);
        else p.reject(new Error(ev.data.error));
      };
      w.onerror = (e) => {
        e.preventDefault?.();
        this.failed = true;
        this.worker = null;
        for (const [, p] of this.pending) p.reject(new Error('__worker__'));
        this.pending.clear();
      };
      return (this.worker = w);
    } catch {
      this.failed = true;
      return null;
    }
  }

  /** sem workers: as tarefas (e os módulos pesados de que dependem) só são carregadas quando precisas */
  private async local<K extends AnalysisName>(name: K, args: AnalysisArgs<K>): Promise<AnalysisResult<K>> {
    const { ANALYSIS_TASKS } = await import('./analysisTasks');
    const vol = this.src.volume(), labels = this.src.labels();
    if (!vol || !labels) throw new Error('Abra um exame e segmente os tecidos primeiro.');
    const c: AnalysisContext = { vol, labels, structs: this.src.structs(), depth: this.src.depth(), names: this.src.names(), midX: this.src.midX(), post: this.src.post?.() ?? null };
    const t0 = performance.now();
    const r = (ANALYSIS_TASKS[name] as (c: AnalysisContext, a: unknown) => AnalysisResult<K>)(c, args);
    this.timings.set(name, { ms: performance.now() - t0, where: 'principal' });
    this.src.onTime?.(name, performance.now() - t0, 'principal');
    return r;
  }

  async run<K extends AnalysisName>(name: K, args: AnalysisArgs<K>): Promise<AnalysisResult<K>> {
    const vol = this.src.volume(), labels = this.src.labels();
    if (!vol || !labels) throw new Error('Abra um exame e segmente os tecidos primeiro.');
    const w = this.ensureWorker();
    if (!w) return this.local(name, args);
    const volKey = this.key(vol);
    const postArr = this.src.post?.() ?? null;
    const postKey = this.key(postArr);
    const structs = this.src.structs(), depth = this.src.depth();
    const req: AnalysisRequest = {
      id: ++this.seq, name, args, volKey, postKey,
      labels: labels.slice(), structs: structs ? structs.slice() : null, depth: depth ? depth.slice() : null,
      names: this.src.names(), midX: this.src.midX(),
    };
    if (volKey !== this.sentVol) req.vol = vol;
    if (postKey !== this.sentPost) req.post = postArr;
    const transfer: Transferable[] = [req.labels.buffer];
    if (req.structs) transfer.push(req.structs.buffer);
    if (req.depth) transfer.push(req.depth.buffer);
    try {
      const res = await new Promise<{ result: AnalysisResult<K>; ms: number }>((resolve, reject) => {
        this.pending.set(req.id, { resolve, reject });
        w.postMessage(req, transfer);
        this.sentVol = volKey;
        this.sentPost = postKey;
      });
      this.timings.set(name, { ms: res.ms, where: 'segundo plano' });
      this.src.onTime?.(name, res.ms, 'segundo plano');
      return res.result;
    } catch (e) {
      if ((e as Error).message === '__worker__') return this.local(name, args);
      if (/volume em falta/.test((e as Error).message)) {
        this.sentVol = -1;
        this.sentPost = -2;
        return this.run(name, args);
      }
      throw e;
    }
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
  }
}
