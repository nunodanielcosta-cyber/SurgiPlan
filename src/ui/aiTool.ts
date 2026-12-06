import { BUILTIN_MODELS, MODEL_PRESETS, type ModelManifest } from '../ai/manifest';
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
/** segundos por janela 96×160×160 em WebAssembly (4 threads), medido; escala com o volume do patch */
const SEC_PER_WINDOW = 20;

/** Painel "Segmentação automática (IA)": vários modelos, executados em sequência. */
export class AiTool {
  private manifests: ModelManifest[] = BUILTIN_MODELS.map((m) => ({ ...m }));
  private models = new Map<string, ArrayBuffer>();
  private available = new Set<string>();
  private selected = new Set<string>(MODEL_PRESETS[0].ids);
  private worker: Worker | null = null;
  private loadedId = '';
  private backend = '';
  private running = false;
  private cancelled = false;

  constructor(private d: AiDeps) {
    const pr = $('ai-presets');
    for (const p of MODEL_PRESETS) {
      const b = document.createElement('button');
      b.className = 'chip';
      b.textContent = p.name;
      b.onclick = () => {
        this.selected = new Set(p.ids);
        this.render();
      };
      pr.appendChild(b);
    }
    for (const id of ['ai-z0', 'ai-z1']) $(id).addEventListener('input', () => this.estimate());
    ($('ai-file') as HTMLInputElement).addEventListener('change', (e) => this.onFiles([...((e.target as HTMLInputElement).files ?? [])]));
    $('ai-run').addEventListener('click', () => this.run());
    $('ai-cancel').addEventListener('click', () => {
      this.cancelled = true;
      this.worker?.postMessage({ type: 'cancel' } satisfies AiRequest);
    });
    $('ai-backend').addEventListener('change', () => (this.loadedId = ''));
    this.scanCache().then(() => this.render());
  }

  private async scanCache() {
    try {
      const c = await caches.open(CACHE);
      for (const m of this.manifests) if (await c.match(`/model/${m.id}`)) this.available.add(m.id);
    } catch {
      /* sem Cache Storage */
    }
    for (const id of this.models.keys()) this.available.add(id);
  }

  private render() {
    const el = $('ai-models');
    el.innerHTML = '';
    for (const m of this.manifests) {
      const row = document.createElement('label');
      row.className = 'm';
      const have = this.available.has(m.id);
      const n = m.keepClasses?.length ?? Object.keys(m.classes).length;
      row.innerHTML =
        `<input type="checkbox" ${this.selected.has(m.id) ? 'checked' : ''}>` +
        `<span class="t">${m.name}<br><span class="d">${m.description} (${n} classes${m.region ? ' · ' + m.region : ''})</span></span>` +
        `<span class="${have ? 'ok' : 'no'}">${have ? '✓ disponível' : 'falta ficheiro'}</span>`;
      (row.querySelector('input') as HTMLInputElement).onchange = (e) => {
        if ((e.target as HTMLInputElement).checked) this.selected.add(m.id);
        else this.selected.delete(m.id);
        this.estimate();
      };
      el.appendChild(row);
    }
    const missing = this.manifests.filter((m) => this.selected.has(m.id) && !this.available.has(m.id));
    $('ai-status').innerHTML = missing.length
      ? `Em falta: ${missing.map((m) => `<code>${m.onnx}</code>`).join(', ')} — gere-os com <code>tools/export_all_models.sh</code> e carregue-os (ficam guardados neste navegador), ou publique-os em <code>models/</code>.`
      : `Modelos prontos${this.backend ? ` · ${this.backend}` : ''}. <span class="muted">TotalSegmentator (Wasserthal et al.), Apache-2.0; ToothFairy3 ver licença do conjunto de dados.</span>`;
    this.estimate();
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
    this.estimate();
  }

  private roi(): { lo: Vec3; hi: Vec3 } | null {
    const v = this.d.volume();
    if (!v) return null;
    const b = this.d.bodyBox();
    const lo: Vec3 = b ? ([...b.lo] as Vec3) : ([...v.origin] as Vec3);
    const hi: Vec3 = b ? ([...b.hi] as Vec3) : [v.origin[0] + (v.dims[0] - 1) * v.spacing[0], v.origin[1] + (v.dims[1] - 1) * v.spacing[1], v.origin[2] + (v.dims[2] - 1) * v.spacing[2]];
    const z0 = Number(($('ai-z0') as HTMLInputElement).value), z1 = Number(($('ai-z1') as HTMLInputElement).value);
    if (Number.isFinite(z0) && Number.isFinite(z1) && z1 > z0) {
      lo[2] = Math.max(lo[2], z0);
      hi[2] = Math.min(hi[2], z1);
    }
    return { lo, hi };
  }

  private cost(m: ModelManifest, r: { lo: Vec3; hi: Vec3 }) {
    const g = makeModelGrid(r.lo, r.hi, m.spacing);
    const n = windowCount(g.dims, m.patchSize, m.stepFraction);
    const tta = 2 ** (m.mirrorAxes?.length ?? 0);
    const rel = (m.patchSize[0] * m.patchSize[1] * m.patchSize[2]) / (96 * 160 * 160);
    return { windows: n, seconds: n * tta * rel * SEC_PER_WINDOW };
  }

  private estimate() {
    const r = this.roi();
    const sel = this.manifests.filter((m) => this.selected.has(m.id));
    if (!r || !sel.length) {
      $('ai-est').textContent = sel.length ? '' : 'Nenhum modelo selecionado.';
      return;
    }
    let w = 0, s = 0;
    for (const m of sel) {
      const c = this.cost(m, r);
      w += c.windows;
      s += c.seconds;
    }
    $('ai-est').textContent =
      `${sel.length} modelo(s) · ${w} janelas · região ${fmt((r.hi[0] - r.lo[0]) / 10)}×${fmt((r.hi[1] - r.lo[1]) / 10)}×${fmt((r.hi[2] - r.lo[2]) / 10)} cm · ` +
      `≈ ${fmt(s / 60, 0)} min em WebAssembly (CPU); com WebGPU tipicamente 10–50× mais rápido.`;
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
    // manifestos primeiro (permitem modelos novos)
    for (const f of files.filter((x) => x.name.endsWith('.json'))) {
      try {
        const m = JSON.parse(await f.text()) as ModelManifest;
        m.classes = Object.fromEntries(Object.entries(m.classes).map(([k, v]) => [Number(k), v]));
        const i = this.manifests.findIndex((x) => x.id === m.id);
        if (i >= 0) this.manifests[i] = { ...m, ...this.manifests[i], classes: m.classes, spacing: m.spacing, patchSize: m.patchSize, normalization: m.normalization };
        else this.manifests.push({ ...m, description: m.description || 'Modelo carregado pelo utilizador' });
      } catch (e) {
        this.d.toast(`Manifesto inválido (${f.name}): ${(e as Error).message}`);
      }
    }
    let n = 0;
    for (const f of files.filter((x) => x.name.endsWith('.onnx'))) {
      const m = this.manifests.find((x) => x.onnx === f.name || `${x.id}.onnx` === f.name);
      if (!m) {
        this.d.toast(`Não reconheço o modelo ${f.name} (carregue também o .json).`);
        continue;
      }
      const buf = await f.arrayBuffer();
      this.models.set(m.id, buf);
      this.available.add(m.id);
      await this.store(m, buf);
      n++;
    }
    if (n) this.d.toast(`${n} modelo(s) carregado(s) e guardado(s) neste navegador.`, true);
    this.render();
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
        this.available.add(m.id);
        return buf;
      }
    } catch {
      /* não publicado junto da aplicação */
    }
    throw new Error(`modelo não disponível: carregue o ficheiro ${m.onnx}`);
  }

  private call(req: AiRequest, transfer: Transferable[] = [], label = ''): Promise<AiResponse> {
    if (!this.worker) this.worker = new Worker(new URL('../worker/ai.worker.ts', import.meta.url), { type: 'module' });
    const w = this.worker;
    return new Promise((resolve) => {
      const on = (ev: MessageEvent<AiResponse>) => {
        const r = ev.data;
        if (r.type === 'progress') {
          ($('ai-prog') as HTMLProgressElement).value = r.done / r.total;
          const eta = r.done ? (r.seconds / r.done) * (r.total - r.done) : 0;
          $('ai-pstat').textContent = `${label}janela ${r.done}/${r.total} · ${fmt(r.seconds)} s · faltam ≈ ${fmt(eta)} s`;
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

  /** corre um conjunto de modelos (ex.: a partir de um cartão regional) */
  async runModels(ids: string[]) {
    this.selected = new Set(ids);
    this.render();
    await this.run();
  }

  async run() {
    if (this.running) return;
    const r = this.roi();
    const v = this.d.volume();
    if (!r || !v) {
      this.d.toast('Carregue primeiro a TAC do doente.');
      return;
    }
    const sel = this.manifests.filter((m) => this.selected.has(m.id));
    if (!sel.length) {
      this.d.toast('Selecione pelo menos um modelo.');
      return;
    }
    this.running = true;
    this.cancelled = false;
    ($('ai-run') as HTMLButtonElement).disabled = true;
    ($('ai-cancel') as HTMLButtonElement).disabled = false;
    $('ai-progress').classList.remove('hidden');
    const t0 = performance.now();
    const done: string[] = [];
    const failed: string[] = [];
    let total = 0;
    try {
      for (let k = 0; k < sel.length && !this.cancelled; k++) {
        const m = sel[k];
        const label = `[${k + 1}/${sel.length}] ${m.name} · `;
        ($('ai-prog') as HTMLProgressElement).value = 0;
        try {
          if (v.modality !== m.modality && v.modality !== 'OT') this.d.toast(`Atenção: ${m.name} foi treinado em ${m.modality}.`);
          $('ai-pstat').textContent = `${label}a carregar o modelo…`;
          if (this.loadedId !== m.id) {
            const buf = await this.getModel(m);
            const res = await this.call({ type: 'load', model: buf.slice(0), manifest: m, backend: ($('ai-backend') as HTMLSelectElement).value as 'auto' });
            if (res.type === 'error') throw new Error(res.message);
            if (res.type === 'loaded') this.backend = res.backend;
            this.loadedId = m.id;
          }
          $('ai-pstat').textContent = `${label}a preparar a imagem…`;
          const prep = await this.d.prepareInput(r.lo, r.hi, m);
          const res = await this.call({ type: 'infer', input: prep.input, dims: prep.grid.dims }, [prep.input.buffer], label);
          if (res.type === 'error') throw new Error(res.message);
          if (res.type !== 'result') throw new Error('resposta inesperada');
          const n = await this.d.applyLabels(prep.grid, res.labels, m);
          total += n;
          done.push(`${m.name} (${n}, ${fmt(res.seconds)} s)`);
        } catch (e) {
          failed.push(`${m.name}: ${(e as Error).message}`);
          if (this.cancelled) break;
        }
      }
      const secs = (performance.now() - t0) / 1000;
      if (done.length) {
        this.d.toast(`IA: ${total} estruturas de ${done.length} modelo(s) em ${fmt(secs / 60, 1)} min (${this.backend}).`, true);
        this.d.log(`Segmentação automática (IA) · ${done.join(' · ')} <span class="m">· ${this.backend}</span>`);
      }
      for (const f of failed) this.d.toast(`IA: ${f}`);
      $('ai-pstat').textContent = this.cancelled ? 'Cancelado.' : `Concluído em ${fmt(secs)} s${failed.length ? ` (${failed.length} modelo(s) com erro)` : ''}.`;
    } finally {
      this.running = false;
      ($('ai-run') as HTMLButtonElement).disabled = false;
      ($('ai-cancel') as HTMLButtonElement).disabled = true;
      this.render();
    }
  }
}
