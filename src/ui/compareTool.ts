import { compareRows, type PlanMetrics } from '../core/planCompare';

export interface CompareDeps {
  metrics: (name: string) => PlanMetrics | null;
  /** plano atual empacotado (sem imagem) */
  snapshot: () => Promise<Uint8Array>;
  restore: (bytes: Uint8Array) => Promise<void>;
  thumbnail: () => string;
  toast: (m: string, ok?: boolean) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Comparação de dois planos alternativos (A/B). */
export class CompareTool {
  private slots: Record<'A' | 'B', { m: PlanMetrics; bytes: Uint8Array } | null> = { A: null, B: null };

  constructor(private d: CompareDeps) {
    $('cmp-a').onclick = () => this.save('A');
    $('cmp-b').onclick = () => this.save('B');
    $('cmp-load-a').onclick = () => this.load('A');
    $('cmp-load-b').onclick = () => this.load('B');
  }

  private async save(k: 'A' | 'B') {
    const m = this.d.metrics(`Plano ${k}`);
    if (!m) {
      this.d.toast('Abra um exame primeiro.');
      return;
    }
    m.thumb = await this.thumb();
    this.slots[k] = { m, bytes: await this.d.snapshot() };
    this.render();
    this.d.toast(`Plano ${k} guardado (${m.steps.length} passos).${this.slots[k === 'A' ? 'B' : 'A'] ? '' : ` Experimente a alternativa e guarde como ${k === 'A' ? 'B' : 'A'}.`}`, true);
  }

  /** miniatura reduzida da vista 3D (a captura completa pode ter vários MB) */
  private thumb(): Promise<string> {
    return new Promise((res) => {
      const src = new Image();
      src.onload = () => {
        const c = document.createElement('canvas');
        c.width = 320;
        c.height = 200;
        const s = Math.max(c.width / src.width, c.height / src.height);
        c.getContext('2d')!.drawImage(src, (c.width - src.width * s) / 2, (c.height - src.height * s) / 2, src.width * s, src.height * s);
        res(c.toDataURL('image/jpeg', 0.8));
      };
      src.onerror = () => res('');
      try {
        src.src = this.d.thumbnail();
      } catch {
        res('');
      }
    });
  }

  private async load(k: 'A' | 'B') {
    const s = this.slots[k];
    if (!s) return;
    await this.d.restore(s.bytes);
    this.d.toast(`Voltou ao plano ${k}.`, true);
  }

  private render() {
    ($('cmp-load-a') as HTMLButtonElement).disabled = !this.slots.A;
    ($('cmp-load-b') as HTMLButtonElement).disabled = !this.slots.B;
    const A = this.slots.A?.m, B = this.slots.B?.m;
    if (!A && !B) {
      $('cmp-table').innerHTML = '';
      return;
    }
    const empty: PlanMetrics = { name: '—', savedAt: '', steps: [], removed: { skin: NaN, fat: NaN, soft: NaN, bone: NaN, total: NaN }, reconCm3: NaN, structsHit: [], extra: [] };
    const rows = compareRows(A ?? empty, B ?? empty);
    const t = (s: string) => new Date(s).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' });
    $('cmp-table').innerHTML =
      `<div class="thumbs">${[A, B].map((m, i) => `<figure>${m?.thumb ? `<img src="${m.thumb}" alt="">` : ''}<figcaption>${m ? `Plano ${i ? 'B' : 'A'} · ${t(m.savedAt)}` : `Plano ${i ? 'B' : 'A'}: por guardar`}</figcaption></figure>`).join('')}</div>` +
      `<table class="tbl"><tr><th></th><th>A</th><th>B</th></tr>${rows
        .map((r) => `<tr><td>${esc(r.label)}</td><td class="${r.better === 'a' && A && B ? 'better' : ''}">${esc(r.a)}</td><td class="${r.better === 'b' && A && B ? 'better' : ''}">${esc(r.b)}</td></tr>`)
        .join('')}</table>` +
      (A && B
        ? `<details class="ai"><summary>Passos de cada plano</summary><div class="grid2 small"><ol>${A.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol><ol>${B.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div></details>`
        : '');
  }

  /** para o relatório */
  summary(): string {
    const A = this.slots.A?.m, B = this.slots.B?.m;
    if (!A || !B) return '';
    const rows = compareRows(A, B);
    return `<b>Comparação de planos A/B</b><table class="tbl"><tr><th></th><th>A</th><th>B</th></tr>${rows.map((r) => `<tr><td>${esc(r.label)}</td><td>${esc(r.a)}</td><td>${esc(r.b)}</td></tr>`).join('')}</table>`;
  }
}
