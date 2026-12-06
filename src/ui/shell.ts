/**
 * Estrutura da interface: barra superior, etapas (separadores) do painel, ecrã de boas-vindas,
 * ajuda e barra de estado. Não contém lógica clínica — apenas organiza e liga os botões existentes.
 */
import { getLang, setLang } from '../i18n/i18n';
import { startTour } from './tour';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export type Tab = 'exame' | 'anatomia' | 'modelo' | 'cirurgia' | 'oncologia' | 'reconstrucao' | 'bloco';
const TABS: Tab[] = ['exame', 'anatomia', 'modelo', 'cirurgia', 'oncologia', 'reconstrucao', 'bloco'];
const TITLES: Record<Tab, [string, string]> = {
  exame: ['Exame', 'Abra o exame, ajuste a separação dos tecidos, junte RM/PET/dose e ligue ao PACS.'],
  anatomia: ['Anatomia', 'Camadas de tecido, estruturas (IA ou manuais) e planos de corte do modelo.'],
  modelo: ['Modelo', 'Atlas anatómico do pescoço ajustado à TAC: nervos, vasos, músculos e paratiroides, com a incerteza de cada um.'],
  cirurgia: ['Cirurgia', 'Escolha uma ferramenta e clique no modelo. Enter aplica, Esc cancela.'],
  oncologia: ['Oncologia', 'Tumor, margens, ressecção em bloco, esvaziamento cervical e via aérea.'],
  reconstrucao: ['Reconstrução', 'Análise do defeito, escolha do retalho, arco de rotação e vasos recetores.'],
  bloco: ['Bloco & doente', 'Plano no bloco operatório, realidade aumentada, navegação e explicação ao doente.'],
};

/** Ajuda contextual da ferramenta ativa (barra de estado). */
const MODE_HINTS: Record<string, string> = {
  navigate: '<b>Navegar</b> — rodar: botão esquerdo · deslocar: botão direito · zoom: roda · clique para posicionar os cortes 2D',
  incision: '<b>Incisão</b> — clique na pele para traçar · Enter aplica · Backspace remove o último ponto · Esc cancela',
  region: '<b>Região</b> — contorne a zona na pele (≥ 3 pontos) · Enter aplica · Esc cancela',
  measure: '<b>Medir</b> — dois cliques no modelo',
  grow: '<b>Crescimento de região</b> — clique na estrutura nas vistas 2D',
  flap: '<b>Retalho local</b> — clique no centro do defeito e ajuste o desenho no painel',
  fibula: '<b>Fíbula</b> — marque os pontos da reconstrução mandibular',
  mandible: '<b>Mandíbula</b> — marque os planos de osteotomia no osso',
  brush: '<b>Pincel</b> — pinte nas vistas 2D (Shift apaga)',
  pivot: '<b>Pivô do retalho</b> — clique no ponto de rotação do pedículo',
  landmark: '<b>Pontos de referência</b> — clique no modelo pela ordem indicada',
};

let current: Tab = 'exame';

export function showTab(tab: Tab, opts: { toggle?: boolean } = {}) {
  if (opts.toggle && tab === current && !document.body.classList.contains('panel-collapsed')) {
    setCollapsed(true);
    return;
  }
  current = tab;
  setCollapsed(false);
  // ?todas: todas as secções visíveis (testes automáticos / ecrãs grandes)
  const all = document.body.classList.contains('all-tabs');
  document.querySelectorAll<HTMLElement>('#sidebar section[data-tab]').forEach((s) => s.classList.toggle('hidden', !all && s.dataset.tab !== tab));
  document.querySelectorAll<HTMLElement>('.rail-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  updateEmpty();
  $('panel-title').textContent = TITLES[tab][0];
  $('panel-sub').textContent = TITLES[tab][1];
  $('sidebar').scrollTop = 0;
  try {
    localStorage.setItem('surgiplan-tab', tab);
  } catch {
    /* sem armazenamento */
  }
}

function updateEmpty() {
  $('empty-tab').classList.toggle('hidden', !(document.body.classList.contains('no-exam') && current !== 'exame'));
}

function setCollapsed(on: boolean) {
  if (document.body.classList.contains('panel-collapsed') === on) return;
  document.body.classList.toggle('panel-collapsed', on);
  // o visualizador 3D reajusta-se pelo ResizeObserver
  window.dispatchEvent(new Event('resize'));
}

/** Mostra a etapa onde está um elemento (ex.: antes de lhe dar foco). */
export function revealElement(el: HTMLElement | null) {
  const sec = el?.closest<HTMLElement>('section[data-tab]');
  if (sec) showTab(sec.dataset.tab as Tab);
  el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

export function setModeHint(mode: string) {
  $('st-mode').innerHTML = MODE_HINTS[mode] ?? '';
}

let caseKind: 'none' | 'dicom' | 'nondicom' | 'demo' | 'plan' = 'none';
export const getCaseKind = () => caseKind;

export function setCase(info: { name: string; detail: string; kind: 'dicom' | 'nondicom' | 'demo' | 'plan' } | null) {
  caseKind = info ? info.kind : 'none';
  const el = $('tb-case').querySelector('.tb-case-name')!;
  const badge = $('tb-badge');
  if (!info) {
    el.textContent = 'Nenhum exame aberto';
    badge.classList.add('hidden');
    $('st-vol').textContent = '';
    $('welcome').classList.remove('hidden');
    document.body.classList.add('no-exam');
    updateEmpty();
    return;
  }
  el.innerHTML = `<b></b> · <span></span>`;
  (el.querySelector('b') as HTMLElement).textContent = info.name;
  (el.querySelector('span') as HTMLElement).textContent = info.detail;
  const B: Record<string, [string, string]> = { dicom: ['DICOM', 'ok'], nondicom: ['NÃO DICOM', 'warn'], demo: ['DEMONSTRAÇÃO', 'demo'], plan: ['PLANO', 'ok'] };
  badge.textContent = B[info.kind][0];
  badge.className = `badge ${B[info.kind][1]}`;
  $('st-vol').textContent = info.detail;
  $('welcome').classList.add('hidden');
  document.body.classList.remove('no-exam');
  updateEmpty();
}

/** Marca as etapas já trabalhadas (ponto verde). */
export function setDone(done: Partial<Record<Tab, boolean>>) {
  for (const t of TABS) {
    const b = document.querySelector<HTMLElement>(`.rail-btn[data-tab="${t}"]`);
    if (!b) continue;
    let d = b.querySelector('.dot-done');
    if (done[t] && !d) {
      d = document.createElement('i');
      d.className = 'dot-done';
      b.appendChild(d);
    } else if (!done[t] && d) d.remove();
  }
}

export function initShell() {
  document.querySelectorAll<HTMLButtonElement>('.rail-btn').forEach((b) => (b.onclick = () => showTab(b.dataset.tab as Tab, { toggle: true })));
  $('panel-collapse').onclick = () => setCollapsed(true);
  $('empty-open').onclick = () => showTab('exame');
  document.body.classList.add('no-exam');
  if (new URLSearchParams(location.search).has('todas')) document.body.classList.add('all-tabs');
  // botões que acionam controlos existentes
  const click = (id: string) => $(id).click();
  $('tb-open').onclick = () => click('in-dir');
  $('tb-save').onclick = () => click('btn-save-plan');
  $('tb-report').onclick = () => click('hp-report');
  $('tb-or').onclick = () => click('or-start');
  $('tb-patient').onclick = () => click('pv-start');
  $('tb-help').onclick = () => $('help-pop').classList.toggle('hidden');
  $('help-close').onclick = () => $('help-pop').classList.add('hidden');
  // visita guiada, privacidade, idioma
  $('tour-start').onclick = () => void startTour();
  $('wl-tour').onclick = () => void startTour();
  const legal = () => {
    $('help-pop').classList.add('hidden');
    $('legal-pop').classList.remove('hidden');
  };
  $('legal-open').onclick = legal;
  $('wl-legal').onclick = legal;
  $('legal-close').onclick = () => $('legal-pop').classList.add('hidden');
  $('legal-pop').onclick = (e) => {
    if (e.target === $('legal-pop')) $('legal-pop').classList.add('hidden');
  };
  const langBtn = $('tb-lang');
  const showLang = () => {
    const en = getLang() === 'en';
    langBtn.textContent = en ? 'PT' : 'EN';
    langBtn.title = en ? 'Português' : 'English';
    $('panel-title').textContent = TITLES[current][0];
    $('panel-sub').textContent = TITLES[current][1];
  };
  langBtn.onclick = () => {
    setLang(getLang() === 'en' ? 'pt' : 'en');
    showLang();
  };
  showLang();
  document.querySelectorAll<HTMLButtonElement>('#welcome [data-click]').forEach((b) => (b.onclick = () => click(b.dataset.click!)));
  const pacs = document.querySelector<HTMLButtonElement>('#welcome [data-action="pacs"]');
  if (pacs)
    pacs.onclick = () => {
      const det = $('hp-url').closest('details');
      if (det) det.open = true;
      revealElement($('hp-url'));
      setTimeout(() => $('hp-url').focus(), 300);
    };
  let saved: Tab | null = null;
  try {
    saved = localStorage.getItem('surgiplan-tab') as Tab | null;
  } catch {
    /* sem armazenamento */
  }
  showTab(saved && TABS.includes(saved) ? saved : 'exame');
  setModeHint('navigate');
}
