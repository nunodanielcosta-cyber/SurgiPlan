import { BUILTIN_MODELS, type ModelManifest } from '../ai/manifest';
import { makeModelGrid, type ModelGrid } from '../ai/preprocess';
import { windowCount } from '../ai/sliding';
import type { Vec3, Volume } from '../core/volume';
import type { AiRequest, AiResponse } from '../worker/ai.worker';

export interface AiDeps {
  volume: () => Volume | null;
  /** caixa LPS do corpo (para a região por omissão) */
  bodyBox: () => { lo: Vec3; hi: Vec3 } | null;
  prepareInput: (lo: Vec3, hi: Vec3, m: ModelManifest) => Promise<{ input: Float32Array; grid: ModelGrid; fromOriginal: boolean }>;
  applyLabels: (grid: ModelGrid, labels: Uint8Array, m: ModelManifest) => Promise<number>;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number, d = 0) => x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d });
const CACHE = 'surgiplan-models-v1';

/** Painel "Segmentação automática (IA)". */
export class AiTool {
  private manifests: ModelManifest[] = BUILTIN_MODELS.map((m) => ({ ...m }));
  private models = new Map<string, ArrayBuffer>();
  private worker: Worker | null = null;
  private loadedId = '';
  private backend = '';
  private running = false;

  constructor(private d: AiDeps) {
    this.renderModels();
    $('ai-model').addEventListener('change', () => this.refresh());
    for (const id of ['ai-z0', 'ai-z1']) $(id).addEventListener('input', () => this.estimate());
    ($('ai-file') as HTMLInputElement).addEventListener('change', (e) => this.onFiles([...((e.target as HTMLInputElement).files ?? [])]));
    $('ai-run').addEventListener('click', () => this.run());
    $('ai-cancel').addEventListener('click', () => this.worker?.postMessage({ type: 'cancel' } satisfies AiRequest));
    $('ai-backend').addEventListener('change', () => (this.loadedId = ''));
    this.refresh();
  }

  private manifest(): ModelManifest {
    const id = ($('ai-model') as HTMLSelectElement).value;
    return this.manifests.find((m) => m.id === id) ?? this.manifests[0];
  }

  private renderModels() {
    const sel = $('ai-model') as HTMLSelectElement;
    const cur = sel.value;
    sel.innerHTML = '';
    for (const m of this.manifests) {
      const o = document.createElement('option');
      o.value = m.id;
      o.textContent = m.name;
      sel.appendChild(o);
    }
    if (cur) sel.value = cur;
  }

  /** Volume carregado: região axial por omissão = corpo inteiro. */
  onVolume() {
    const b = this.d.bodyBox();
    const v = this.d.volume();
    if (!v) return;
    const lo = b?.lo ?? v.origin;
    const hi = b?.hi ?? [v.origin[0] + (v.dims[0] - 1) * v.spacing[0], v.origin[1] + (v.dims[1] - 1) * v.spacing[1], v.origin[2] + (v.dims[2] - 1) * v.spacing[2]];
    ($('ai-z0') as HTMLInputElement).value = String(Math.round(lo[2]));
    ($('ai-z1') as HTMLInputElement).value = String(Math.round(hi[2]));
    this.refresh();
  }

  private roi(): { lo: Vec3; hi: Vec3 } | null {
    const v = this.d.volume();
    if (!v) return null;
    const b = this.d.bodyBox();
    const lo: Vec3 = b ? [...b.lo] as Vec3 : [...v.origin] as Vec3;
    const hi: Vec3 = b ? [...b.hi] as Vec3 : [v.origin[0] + (v.dims[0] - 1) * v.spacing[0], v.origin[1] + (v.dims[1] - 1) * v.spacing[1], v.origin[2] + (v.dims[2] - 1) * v.spacing[2]];
    const z0 = Number(($('ai-z0') as HTMLInputElement).value), z1 = Number(($('ai-z1') as HTMLInputElement).value);
    if (Number.isFinite(z0) && Number.isFinite(z1) && z1 > z0) {
      lo[2] = Math.max(lo[2], z0);
      hi[2] = Math.min(hi[2], z1);
    }
    return { lo, hi };
  }

  private async refresh() {
    const m = this.manifest();
    const have = this.models.has(m.id) || (await this.cached(m)) !== null;
    $('ai-status').innerHTML = have
      ? `Modelo disponível${this.loadedId === m.id ? ` · ${this.backend}` : ''}. <span class="muted">${m.license}</span>`
      : `Modelo por carregar: escolha o ficheiro <code>${m.onnx}</code> (gerado com <code>tools/export_nnunet_onnx.py</code>), ou publique-o em <code>models/</code> junto da aplicação.`;
    $('ai-desc').textContent = m.description;
    this.estimate();
  }

  private estimate() {
    const r = this.roi();
    if (!r) {
      $('ai-est').textContent = '';
      return;
    }
    const m = this.manifest();
    const g = makeModelGrid(r.lo, r.hi, m.spacing);
    const n = windowCount(g.dims, m.patchSize, m.stepFraction);
    const C = Object.keys(m.classes).length + 1;
    const memMB = (C * m.patchSize[0] * Math.max(g.dims[1], m.patchSize[1]) * Math.max(g.dims[2], m.patchSize[2]) * 4 + g.dims[0] * g.dims[1] * g.dims[2] * 5) / 1e6;
    $('ai-est').textContent =
      `${n} janelas de ${m.patchSize.join('×')} · região ${fmt((r.hi[0] - r.lo[0]) / 10)}×${fmt((r.hi[1] - r.lo[1]) / 10)}×${fmt((r.hi[2] - r.lo[2]) / 10)} cm · ` +
      `≈ ${fmt((n * 25) / 60, 1)} min em WebAssembly, menos de 1 min com WebGPU · memória ≈ ${fmt(memMB)} MB`;
  }

  private async cached(m: ModelManifest): Promise<ArrayBuffer | null> {
    try {
      const c = await caches.open(CACHE);
      const r = await c.match(`/model/${m.id}`);
      return r ? await r.arrayBuffer() : null;
    } catch {
      return null;
    }
  }

  private async store(m: ModelManifest, buf: ArrayBuffer) {
    try {
      const c = await caches.open(CACHE);
      await c.put(`/model/${m.id}`, new Response(buf.slice(0)));
    } catch {
      /* sem Cache Storage: fica só nesta sessão */
    }
  }

  private async onFiles(files: File[]) {
    const json = files.find((f) => f.name.endsWith('.json'));
    const onnx = files.find((f) => f.name.endsWith('.onnx'));
    if (json) {
      try {
        const m = JSON.parse(await json.text()) as ModelManifest;
        m.classes = Object.fromEntries(Object.entries(m.classes).map(([k, v]) => [Number(k), v]));
        const i = this.manifests.findIndex((x) => x.id === m.id);
        if (i >= 0) this.manifests[i] = { ...this.manifests[i], ...m };
        else this.manifests.push(m);
        this.renderModels();
        ($('ai-model') as HTMLSelectElement).value = m.id;
      } catch (e) {
        this.d.toast(`Manifesto inválido: ${(e as Error).message}`);
        return;
      }
    }
    if (onnx) {
      const m = this.manifest();
      const buf = await onnx.arrayBuffer();
      this.models.set(m.id, buf);
      this.loadedId = '';
      await this.store(m, buf);
      this.d.toast(`Modelo "${m.name}" carregado (${fmt(buf.byteLength / 1e6)} MB) e guardado neste navegador.`, true);
    }
    this.refresh();
  }

  private async getModel(m: ModelManifest): Promise<ArrayBuffer> {
    const mem = this.models.get(m.id);
    if (mem) return mem;
    const c = await this.cached(m);
    if (c) return c;
    try {
      const r = await fetch(`models/${m.onnx}`);
      if (r.ok) {
        const buf = await r.arrayBuffer();
        await this.store(m, buf);
        return buf;
      }
    } catch {
      /* não publicado junto da aplicação */
    }
    throw new Error(`Modelo não disponível: carregue o ficheiro ${m.onnx}.`);
  }

  private call(req: AiRequest, transfer: Transferable[] = []): Promise<AiResponse> {
    if (!this.worker) this.worker = new Worker(new URL('../worker/ai.worker.ts', import.meta.url), { type: 'module' });
    const w = this.worker;
    return new Promise((resolve) => {
      const on = (ev: MessageEvent<AiResponse>) => {
        const r = ev.data;
        if (r.type === 'progress') {
          ($('ai-prog') as HTMLProgressElement).value = r.done / r.total;
          const eta = r.done ? (r.seconds / r.done) * (r.total - r.done) : 0;
          $('ai-pstat').textContent = `janela ${r.done}/${r.total} · ${fmt(r.seconds)} s · faltam ≈ ${fmt(eta)} s`;
          return;
        }
        w.removeEventListener('message', on);
        resolve(r);
      };
      const fail = (ev: ErrorEvent | MessageEvent) => {
        w.removeEventListener('message', on);
        const msg = 'message' in ev && typeof ev.message === 'string' && ev.message ? ev.message : 'o worker de IA falhou (memória ou módulo WebAssembly)';
        this.worker?.terminate();
        this.worker = null;
        this.loadedId = '';
        resolve({ type: 'error', message: msg });
      };
      w.addEventListener('message', on);
      w.addEventListener('error', fail as (e: ErrorEvent) => void, { once: true });
      w.addEventListener('messageerror', fail as (e: MessageEvent) => void, { once: true });
      w.postMessage(req, transfer);
    });
  }

  async run() {
    if (this.running) return;
    const r = this.roi();
    if (!r || !this.d.volume()) {
      this.d.toast('Carregue primeiro a TAC do doente.');
      return;
    }
    const m = this.manifest();
    if (this.d.volume()!.modality !== m.modality && this.d.volume()!.modality !== 'OT')
      this.d.toast(`Atenção: o modelo foi treinado em ${m.modality} e a imagem é ${this.d.volume()!.modality}.`);
    this.running = true;
    ($('ai-run') as HTMLButtonElement).disabled = true;
    ($('ai-cancel') as HTMLButtonElement).disabled = false;
    $('ai-progress').classList.remove('hidden');
    ($('ai-prog') as HTMLProgressElement).value = 0;
    try {
      $('ai-pstat').textContent = 'A carregar o modelo…';
      if (this.loadedId !== m.id) {
        const buf = await this.getModel(m);
        const res = await this.call({ type: 'load', model: buf.slice(0), manifest: m, backend: ($('ai-backend') as HTMLSelectElement).value as 'auto' });
        if (res.type === 'error') throw new Error(res.message);
        if (res.type === 'loaded') this.backend = res.backend;
        this.loadedId = m.id;
        this.refresh();
      }
      $('ai-pstat').textContent = 'A preparar a imagem…';
      const prep = await this.d.prepareInput(r.lo, r.hi, m);
      const res = await this.call({ type: 'infer', input: prep.input, dims: prep.grid.dims }, [prep.input.buffer]);
      if (res.type === 'error') throw new Error(res.message);
      if (res.type !== 'result') throw new Error('Resposta inesperada.');
      const n = await this.d.applyLabels(prep.grid, res.labels, m);
      this.d.toast(`IA: ${n} estruturas segmentadas em ${fmt(res.seconds)} s (${this.backend}).`, true);
      this.d.log(
        `Segmentação automática (IA) · ${m.name} · ${n} estruturas · ${fmt(res.seconds)} s (${this.backend})` +
          `${prep.fromOriginal ? '' : ' <span class="m">· a partir do volume de trabalho</span>'}`,
      );
      $('ai-pstat').textContent = `Concluído em ${fmt(res.seconds)} s.`;
    } catch (e) {
      this.d.toast(`IA: ${(e as Error).message}`);
      $('ai-pstat').textContent = (e as Error).message;
    } finally {
      this.running = false;
      ($('ai-run') as HTMLButtonElement).disabled = false;
      ($('ai-cancel') as HTMLButtonElement).disabled = true;
    }
  }
}
