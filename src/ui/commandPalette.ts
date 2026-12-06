import { search, type SearchItem } from '../core/search';
import { revealElement } from './shell';

interface Entry extends SearchItem {
  el: HTMLElement;
  kind: 'action' | 'card';
  disabled: boolean;
  /** onde está (etapa › cartão) */
  where: string;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const TAB_NAMES: Record<string, string> = { exame: 'Exame', anatomia: 'Anatomia', cirurgia: 'Cirurgia', oncologia: 'Oncologia', reconstrucao: 'Reconstrução', bloco: 'Bloco & doente' };
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

/**
 * Paleta de comandos (⌘K / Ctrl+K): encontra qualquer ferramenta ou botão da aplicação pelo nome,
 * mostra a etapa onde está e executa-o.
 */
export class CommandPalette {
  private entries: Entry[] = [];
  private shown: Entry[] = [];
  private sel = 0;

  constructor(private toast: (m: string) => void) {
    $('tb-search').onclick = () => this.open();
    $('cp-input').addEventListener('input', () => this.render());
    $('cp-input').addEventListener('keydown', (e) => this.key(e as KeyboardEvent));
    $('cp-pop').addEventListener('pointerdown', (e) => {
      if (e.target === $('cp-pop')) this.close();
    });
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement).tagName;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        this.isOpen() ? this.close() : this.open();
      } else if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !this.isOpen()) {
        e.preventDefault();
        this.open();
      }
    });
  }

  isOpen() {
    return !$('cp-pop').classList.contains('hidden');
  }

  /** índice construído ao abrir (os textos mudam com o idioma e o estado) */
  private index() {
    const out: Entry[] = [];
    const seen = new Set<HTMLElement>();
    document.querySelectorAll<HTMLElement>('#sidebar section.card[data-tab]').forEach((card) => {
      const title = text(card.querySelector('h2, h3'));
      if (!title) return;
      const tab = TAB_NAMES[card.dataset.tab!] ?? '';
      out.push({ el: card, kind: 'card', label: title, context: `${tab} ${text(card.querySelector('p'))}`.slice(0, 220), disabled: false, where: tab });
      card.querySelectorAll<HTMLElement>('button, label.btn').forEach((b) => {
        const lbl = text(b);
        if (!lbl || lbl.length < 3 || seen.has(b) || b.closest('.hidden:not(section)')) return;
        seen.add(b);
        out.push({ el: b, kind: 'action', label: lbl, context: `${tab} › ${title} ${b.title ?? ''}`, disabled: (b as HTMLButtonElement).disabled === true, where: `${tab} › ${title}` });
      });
    });
    // barra superior e vistas
    document.querySelectorAll<HTMLElement>('#topbar .tb-btn, #view-buttons button').forEach((b) => {
      if (b.id === 'tb-search') return;
      const lbl = text(b) || b.title;
      if (!lbl) return;
      const where = b.closest('#view-buttons') ? 'Vista 3D' : 'Barra superior';
      out.push({ el: b, kind: 'action', label: b.id === 'tb-lang' ? 'Mudar idioma (PT/EN)' : lbl, context: `${where} ${b.title ?? ''}`, disabled: (b as HTMLButtonElement).disabled === true, where });
    });
    this.entries = out;
  }

  open() {
    this.index();
    $('cp-pop').classList.remove('hidden');
    const inp = $('cp-input') as HTMLInputElement;
    inp.value = '';
    this.render();
    inp.focus();
  }

  close() {
    $('cp-pop').classList.add('hidden');
  }

  private render() {
    const q = ($('cp-input') as HTMLInputElement).value;
    this.shown = q.trim() ? search(q, this.entries, 14) : this.entries.filter((e) => e.kind === 'card').slice(0, 14);
    this.sel = 0;
    const list = $('cp-list');
    if (!this.shown.length) {
      list.innerHTML = `<li class="cp-empty">Nada encontrado para «${esc(q)}».</li>`;
      return;
    }
    list.innerHTML = this.shown
      .map((e, i) => {
        const ctx = e.where;
        return `<li data-i="${i}" class="${i === 0 ? 'sel' : ''}${e.disabled ? ' dis' : ''}"><span class="cp-k ${e.kind}">${e.kind === 'card' ? 'Secção' : 'Ação'}</span><b>${esc(e.label)}</b><span class="cp-ctx">${esc(ctx.slice(0, 70))}</span></li>`;
      })
      .join('');
    list.querySelectorAll<HTMLElement>('li[data-i]').forEach((li) => {
      li.onclick = () => this.run(this.shown[Number(li.dataset.i)]);
      li.onpointermove = () => this.select(Number(li.dataset.i));
    });
  }

  private select(i: number) {
    this.sel = Math.max(0, Math.min(this.shown.length - 1, i));
    $('cp-list')
      .querySelectorAll('li')
      .forEach((li, k) => li.classList.toggle('sel', k === this.sel));
    $('cp-list').querySelector('li.sel')?.scrollIntoView({ block: 'nearest' });
  }

  private key(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') this.select(this.sel + 1);
    else if (e.key === 'ArrowUp') this.select(this.sel - 1);
    else if (e.key === 'Enter') {
      const it = this.shown[this.sel];
      if (it) this.run(it);
    } else if (e.key === 'Escape') this.close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  private run(e: Entry) {
    this.close();
    const inPanel = !!e.el.closest('#sidebar');
    if (inPanel) revealElement(e.el);
    const target = e.kind === 'card' ? e.el : (e.el.closest<HTMLElement>('section.card') ?? e.el);
    target.classList.remove('cp-flash');
    void target.offsetWidth;
    target.classList.add('cp-flash');
    setTimeout(() => target.classList.remove('cp-flash'), 1600);
    if (e.kind !== 'action') return;
    if ((e.el as HTMLButtonElement).disabled) {
      this.toast(`«${e.label}» ainda não está disponível: veja o que falta neste cartão.`);
      return;
    }
    // deixa o painel abrir antes de acionar (os diálogos de ficheiros precisam do gesto do utilizador: é síncrono)
    e.el.click();
  }
}
