/**
 * Conjunto de processos de cálculo (um por núcleo, até 8), usado pelo processo principal de imagem.
 * - Malhas e leitura de DICOM: repartidas por tarefas (cópias dos dados).
 * - Distâncias e desfoque: repartidos por linhas em memória partilhada (SharedArrayBuffer), só
 *   quando a página tem isolamento de origem; sem ele, fazem-se num só processo.
 */
import { EDT_INF, gaussKernel, lineCount } from '../core/lineOps';
import type { Dims, Vec3 } from '../core/volume';
import type { MeshData } from '../core/surfaceNets';
import type { DicomSlice } from '../core/dicom';

export type ComputeTask =
  | { t: 'edt'; f: Float32Array; dims: Dims; spacing: Vec3; axis: number; from: number; to: number }
  | { t: 'edtFinish'; f: Float32Array; maxDist: number; from: number; to: number }
  | { t: 'blur'; src: Float32Array; dst: Float32Array; dims: Dims; kernel: Float32Array; axis: number; from: number; to: number }
  | {
      t: 'mesh'; kind: 'tissue' | 'struct'; labels: Uint8Array; ids: number[]; smoothing: number;
      dims: Dims; spacing: Vec3; origin: Vec3; structs?: Uint8Array; visibleStructs?: number[]; tissue?: Uint8Array;
    }
  | { t: 'parse'; files: ArrayBuffer[] };

export type MeshResult = { id: number; mesh: MeshData; vertexLabels?: Uint8Array };

export class ComputePool {
  readonly size: number;
  readonly shared: boolean;
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  private queue: { task: ComputeTask; transfer: Transferable[]; resolve: (r: any) => void; reject: (e: Error) => void }[] = [];
  private pending = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void; w: Worker }>();
  private seq = 0;

  constructor(size: number) {
    this.size = Math.max(1, Math.min(8, size));
    this.shared = typeof SharedArrayBuffer !== 'undefined' && (self as any).crossOriginIsolated === true;
  }

  /** Há vantagem em repartir (mais de um núcleo e workers disponíveis neste contexto). */
  get parallel() {
    return this.size > 1 && typeof Worker !== 'undefined';
  }

  private spawn(): Worker {
    const w = new Worker(new URL('./compute.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const p = this.pending.get(ev.data.id);
      if (!p) return;
      this.pending.delete(ev.data.id);
      if (ev.data.ok) p.resolve(ev.data.result);
      else p.reject(new Error(ev.data.error));
      this.release(p.w);
    };
    w.onerror = (e) => {
      for (const [id, p] of this.pending) if (p.w === w) {
        this.pending.delete(id);
        p.reject(new Error(e.message || 'erro no processo de cálculo'));
      }
    };
    this.workers.push(w);
    return w;
  }

  private release(w: Worker) {
    const next = this.queue.shift();
    if (next) this.dispatch(w, next);
    else this.idle.push(w);
  }

  private dispatch(w: Worker, job: (typeof this.queue)[number]) {
    const id = ++this.seq;
    this.pending.set(id, { resolve: job.resolve, reject: job.reject, w });
    w.postMessage({ id, task: job.task }, job.transfer);
  }

  run<R = unknown>(task: ComputeTask, transfer: Transferable[] = []): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      const job = { task, transfer, resolve, reject };
      const w = this.idle.pop() ?? (this.workers.length < this.size ? this.spawn() : null);
      if (w) this.dispatch(w, job);
      else this.queue.push(job);
    });
  }

  /** Reparte [0, n) em blocos, um por processo. */
  private chunks(n: number): [number, number][] {
    const k = Math.min(this.size, Math.max(1, Math.floor(n / 64)));
    return Array.from({ length: k }, (_, i) => [Math.floor((i * n) / k), Math.floor(((i + 1) * n) / k)] as [number, number]);
  }

  private sharedF32(n: number): Float32Array {
    return new Float32Array(new SharedArrayBuffer(n * 4));
  }

  /** Distância euclidiana exata (mm), em paralelo por linhas. Requer `shared`. */
  async distance(seed: Uint8Array, dims: Dims, spacing: Vec3, maxDist = Infinity): Promise<Float32Array> {
    const n = seed.length;
    const f = this.sharedF32(n);
    for (let i = 0; i < n; i++) f[i] = seed[i] ? 0 : EDT_INF;
    for (let axis = 0; axis < 3; axis++)
      await Promise.all(this.chunks(lineCount(dims, axis)).map(([from, to]) => this.run({ t: 'edt', f, dims, spacing, axis, from, to })));
    await Promise.all(this.chunks(n).map(([from, to]) => this.run({ t: 'edtFinish', f, maxDist, from, to })));
    return Float32Array.from(f);
  }

  /** Desfoque gaussiano 3D, em paralelo por linhas. Requer `shared`. */
  async blur(src: Float32Array, dims: Dims, sigma: number): Promise<Float32Array> {
    const n = src.length;
    let a = this.sharedF32(n), b = this.sharedF32(n);
    a.set(src);
    const kernel = gaussKernel(sigma);
    for (let axis = 0; axis < 3; axis++) {
      await Promise.all(this.chunks(lineCount(dims, axis)).map(([from, to]) => this.run({ t: 'blur', src: a, dst: b, dims, kernel, axis, from, to })));
      [a, b] = [b, a];
    }
    return Float32Array.from(a);
  }

  private sharedCopy<T extends Uint8Array | undefined>(a: T): T {
    if (!a || !this.shared) return a;
    const c = new Uint8Array(new SharedArrayBuffer(a.length));
    c.set(a);
    return c as T;
  }

  /**
   * Malhas repartidas pelos processos (as mais pesadas — ex.: a superfície corporal — primeiro).
   * Com memória partilhada, uma tarefa por malha; sem ela, um grupo por processo (uma só cópia do volume cada).
   */
  async meshes(base: Omit<Extract<ComputeTask, { t: 'mesh' }>, 't' | 'ids'>, ids: number[], heavyFirst: number[] = []): Promise<MeshResult[]> {
    const order = [...ids].sort((x, y) => Number(heavyFirst.includes(y)) - Number(heavyFirst.includes(x)));
    const b = { ...base, labels: this.sharedCopy(base.labels), structs: this.sharedCopy(base.structs), tissue: this.sharedCopy(base.tissue) };
    let groups: number[][];
    if (this.shared) groups = order.map((id) => [id]);
    else {
      const k = Math.min(this.size, order.length);
      groups = Array.from({ length: k }, () => []);
      order.forEach((id, i) => groups[i % k].push(id));
    }
    const parts = await Promise.all(groups.map((g) => this.run<MeshResult[]>({ t: 'mesh', ...b, ids: g })));
    const byId = new Map(parts.flat().map((m) => [m.id, m]));
    return ids.map((id) => byId.get(id)!);
  }

  /** Lê ficheiros DICOM em paralelo; devolve os cortes pela ordem original (null = não é imagem). */
  async parse(files: ArrayBuffer[], progress?: (done: number) => void): Promise<{ slices: (DicomSlice | null)[]; error: string | null }> {
    const per = Math.max(4, Math.ceil(files.length / (this.size * 4)));
    const groups: ArrayBuffer[][] = [];
    for (let i = 0; i < files.length; i += per) groups.push(files.slice(i, i + per));
    let done = 0, error: string | null = null;
    const res = await Promise.all(
      groups.map((g) =>
        this.run<{ slices: (DicomSlice | null)[]; error: string | null }>({ t: 'parse', files: g }, g).then((r) => {
          done += g.length;
          progress?.(done);
          if (r.error) error = r.error;
          return r.slices;
        }),
      ),
    );
    return { slices: res.flat(), error };
  }

  terminate() {
    for (const w of this.workers) w.terminate();
    this.workers = [];
    this.idle = [];
  }
}
