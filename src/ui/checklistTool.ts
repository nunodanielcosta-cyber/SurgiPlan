import { evaluateChecklist, progress, type CheckItem, type PlanFacts } from '../core/checklist';
import { revealElement } from './shell';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const ICON: Record<string, string> = { ok: '✓', warn: '!', todo: '', na: '–' };
/** onde se resolve cada item automático */
const GOTO: Record<string, string> = {
  exam: 'btn-phantom',
  seg: 'btn-segment',
  crit: 'ai-run',
  steps: 'btn-apply',
  margin: 'on-margin-show',
  recon: 'mirror-card',
  implants: 'implant-card',
  airway: 'aw-run',
  save: 'btn-save-plan',
  report: 'hp-report',
};

/** Lista de verificação do plano antes do bloco operatório. */
export class ChecklistTool {
  manual: Record<string, boolean> = {};
  items: CheckItem[] = [];

  constructor(private facts: () => PlanFacts) {
    $('ck-list').addEventListener('change', (e) => {
      const t = e.target as HTMLInputElement;
      if (t.dataset.ck) {
        this.manual[t.dataset.ck] = t.checked;
        this.refresh();
      }
    });
    $('ck-list').addEventListener('click', (e) => {
      const a = (e.target as HTMLElement).closest<HTMLElement>('[data-goto]');
      if (!a) return;
      const el = document.getElementById(a.dataset.goto!);
      if (!el) return;
      revealElement(el);
      const card = el.closest<HTMLElement>('section.card') ?? el;
      card.classList.remove('cp-flash');
      void card.offsetWidth;
      card.classList.add('cp-flash');
    });
  }

  refresh() {
    this.items = evaluateChecklist(this.facts(), this.manual);
    const p = progress(this.items);
    const pct = p.total ? Math.round((100 * p.done) / p.total) : 0;
    $('ck-progress').innerHTML =
      `<div class="ck-ring" style="--p:${pct}"><span>${pct}<small>%</small></span></div>` +
      `<div><b>${p.done} de ${p.total} itens confirmados</b><span class="muted small">${p.warn ? `${p.warn} alerta(s) a rever` : p.done === p.total ? 'Plano pronto para o bloco.' : 'Complete os itens em falta.'}</span></div>`;
    const auto = this.items.filter((i) => !i.manual), man = this.items.filter((i) => i.manual);
    $('ck-list').innerHTML =
      `<ul class="ck">${auto
        .map(
          (i) =>
            `<li class="ck-${i.status}"><i>${ICON[i.status]}</i><div><b>${esc(i.label)}</b><span>${esc(i.detail)}</span></div>${i.status !== 'ok' && GOTO[i.id] && document.getElementById(GOTO[i.id]) ? `<button class="btn ghost sm" data-goto="${GOTO[i.id]}">Ir</button>` : ''}</li>`,
        )
        .join('')}</ul>` +
      `<p class="ck-h">Confirmado pela equipa</p><ul class="ck">${man
        .map((i) => `<li class="ck-${i.status}"><label><input type="checkbox" data-ck="${i.id}" ${i.status === 'ok' ? 'checked' : ''}/><b>${esc(i.label)}</b></label></li>`)
        .join('')}</ul>`;
    // ponto na etapa "Bloco" quando tudo está confirmado
    $('tb-ck').textContent = p.total ? `${p.done}/${p.total}` : '';
    $('tb-ck').className = `tb-ck ${p.warn ? 'warn' : p.done === p.total ? 'ok' : ''}`;
  }

  serialize() {
    return { ...this.manual };
  }

  restore(m: Record<string, boolean> | undefined) {
    this.manual = { ...(m ?? {}) };
    this.refresh();
  }

  /** para o relatório */
  summary(): string {
    if (!this.items.length) return '';
    const p = progress(this.items);
    return `<b>Lista de verificação</b> (${p.done}/${p.total})<ul>${this.items.map((i) => `<li>${i.status === 'ok' ? '☑' : i.status === 'warn' ? '⚠' : '☐'} ${esc(i.label)}${i.detail ? ` — ${esc(i.detail)}` : ''}</li>`).join('')}</ul>`;
  }
}
