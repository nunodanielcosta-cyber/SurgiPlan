/**
 * Visita guiada: destaca, passo a passo, as partes principais da interface sobre a demonstração.
 */
import { getLang } from '../i18n/i18n';
import { showTab, type Tab } from './shell';

interface Step {
  sel: string;
  tab?: Tab;
  pt: [string, string];
  en: [string, string];
}

const STEPS: Step[] = [
  { sel: '#tb-case', pt: ['Exame aberto', 'Aqui vê o exame em uso e o tipo de dados: DICOM, imagens aproximadas (não DICOM), plano ou demonstração.'], en: ['Open scan', 'The scan in use and the kind of data: DICOM, approximate images (non-DICOM), plan or demo.'] },
  { sel: '#rail', pt: ['Etapas do planeamento', 'O trabalho segue estas etapas, de cima para baixo. Cada uma mostra só as ferramentas dessa fase; o ponto verde marca as etapas já trabalhadas.'], en: ['Planning steps', 'Work follows these steps, top to bottom. Each one shows only the tools for that phase; the green dot marks steps already worked on.'] },
  { sel: '#sidebar', tab: 'anatomia', pt: ['Painel da etapa', 'As ferramentas da etapa escolhida. Em Anatomia mostra e esconde as camadas (pele, gordura, músculo, osso, via aérea) e as estruturas.'], en: ['Step panel', 'Tools for the chosen step. In Anatomy you show and hide layers (skin, fat, muscle, bone, airway) and structures.'] },
  { sel: '#viewport canvas', pt: ['Modelo 3D', 'Rodar com o botão esquerdo, deslocar com o direito, zoom com a roda (no tablet: um, dois dedos e pinça). Um clique posiciona os cortes 2D.'], en: ['3D model', 'Rotate with the left button, pan with the right, zoom with the wheel (on a tablet: one or two fingers and pinch). A click positions the 2D slices.'] },
  { sel: '#view-buttons', pt: ['Vistas e aspeto', 'Vistas padrão do doente, o aspeto realista dos tecidos e a renderização cinemática.'], en: ['Views and look', 'Standard patient views, the realistic tissue look and cinematic rendering.'] },
  { sel: '#slices', pt: ['Cortes 2D', 'Axial, coronal e sagital, sempre sincronizados com o 3D. A janela escolhe partes moles, osso, cérebro ou pulmão.'], en: ['2D slices', 'Axial, coronal and sagittal, always in sync with 3D. The window picks soft tissue, bone, brain or lung.'] },
  { sel: '#md-run', tab: 'modelo', pt: ['Modelo anatómico', 'Ajusta um atlas do pescoço ao doente: nervos, vasos, músculos e paratiroides, ancorados no que a TAC mostra, com a incerteza de cada estrutura e o contacto com o tumor.'], en: ['Anatomical model', 'Fits a neck atlas to the patient: nerves, vessels, muscles and parathyroids, anchored on what the CT shows, with each structure\'s uncertainty and tumour contact.'] },
  { sel: '#modes', tab: 'cirurgia', pt: ['Ferramentas cirúrgicas', 'Escolha uma ferramenta (incisão, região, retalho, mandíbula, fíbula, medir) e clique no modelo. Enter aplica, Esc cancela. As estruturas críticas são preservadas e avisadas.'], en: ['Surgical tools', 'Pick a tool (incision, region, flap, mandible, fibula, measure) and click on the model. Enter applies, Esc cancels. Critical structures are preserved and flagged.'] },
  { sel: '#btn-undo', pt: ['Desfazer e refazer', 'Cada operação pode ser desfeita (Ctrl+Z) e refeita (Ctrl+Y). O registo do plano fica no painel de Cirurgia.'], en: ['Undo and redo', 'Every operation can be undone (Ctrl+Z) and redone (Ctrl+Y). The plan log is in the Surgery panel.'] },
  { sel: '#tb-save', pt: ['Guardar', 'Guarda o plano num ficheiro .surgiplan. O trabalho também é gravado automaticamente neste navegador e pode ser recuperado no ecrã inicial.'], en: ['Save', 'Saves the plan as a .surgiplan file. Work is also autosaved in this browser and can be recovered from the start screen.'] },
  { sel: '#tb-or', pt: ['Bloco operatório', 'Ecrã inteiro com o plano passo a passo, para o bloco (pedal ou apresentador avança os passos).'], en: ['Operating room', 'Full screen, step-by-step plan for the OR (a pedal or presenter advances the steps).'] },
  { sel: '#tb-patient', pt: ['Explicar ao doente', 'Uma vista simples, com antes e depois, e um folheto para o doente levar.'], en: ['Explain to the patient', 'A simple before-and-after view, and a leaflet for the patient to take home.'] },
  { sel: '#tb-help', pt: ['Ajuda', 'Os atalhos e esta visita estão sempre aqui. Bom planeamento!'], en: ['Help', 'Shortcuts and this tour are always here. Happy planning!'] },
];

const $ = (id: string) => document.getElementById(id)!;
let idx = -1;
let spot: HTMLDivElement, pop: HTMLDivElement;

function ensureDom() {
  if (spot) return;
  spot = document.createElement('div');
  spot.id = 'tour-spot';
  pop = document.createElement('div');
  pop.id = 'tour-pop';
  pop.setAttribute('role', 'dialog');
  pop.innerHTML = '<div class="tp-count"></div><h3></h3><p></p><div class="tp-actions"><button class="btn" data-a="end"></button><span></span><button class="btn" data-a="prev"></button><button class="btn primary" data-a="next"></button></div>';
  document.body.append(spot, pop);
  pop.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>('[data-a]')?.dataset.a;
    if (a === 'end') end();
    else if (a === 'prev') go(idx - 1);
    else if (a === 'next') go(idx + 1);
  });
  window.addEventListener('resize', () => idx >= 0 && place());
  document.addEventListener('keydown', (e) => {
    if (idx < 0) return;
    if (e.key === 'Escape') end();
    else if (e.key === 'ArrowRight' || e.key === 'Enter') go(idx + 1);
    else if (e.key === 'ArrowLeft') go(idx - 1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}

function target(): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(STEPS[idx].sel);
  return el && el.getBoundingClientRect().width > 0 ? el : null;
}

function place() {
  const el = target();
  const r = el?.getBoundingClientRect() ?? new DOMRect(innerWidth / 2, innerHeight / 2, 0, 0);
  const pad = 6;
  Object.assign(spot.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + 2 * pad}px`, height: `${r.height + 2 * pad}px` });
  const pw = pop.offsetWidth, ph = pop.offsetHeight, m = 14;
  // à direita, por baixo, à esquerda ou por cima — onde couber
  let x: number, y: number;
  if (r.right + m + pw < innerWidth) [x, y] = [r.right + m, r.top];
  else if (r.bottom + m + ph < innerHeight) [x, y] = [r.left, r.bottom + m];
  else if (r.left - m - pw > 0) [x, y] = [r.left - m - pw, r.top];
  else [x, y] = [r.left, r.top - m - ph];
  if (r.width > innerWidth * 0.5 && r.height > innerHeight * 0.5) [x, y] = [r.left + r.width / 2 - pw / 2, r.top + r.height - ph - 40];
  pop.style.left = `${Math.max(12, Math.min(innerWidth - pw - 12, x))}px`;
  pop.style.top = `${Math.max(12, Math.min(innerHeight - ph - 12, y))}px`;
}

function go(i: number) {
  if (i >= STEPS.length) return end();
  if (i < 0) return;
  idx = i;
  const s = STEPS[i];
  if (s.tab) showTab(s.tab);
  const en = getLang() === 'en';
  const [title, text] = en ? s.en : s.pt;
  pop.querySelector('.tp-count')!.textContent = `${i + 1} / ${STEPS.length}`;
  pop.querySelector('h3')!.textContent = title;
  pop.querySelector('p')!.textContent = text;
  const [bEnd, bPrev, bNext] = ['end', 'prev', 'next'].map((a) => pop.querySelector<HTMLButtonElement>(`[data-a="${a}"]`)!);
  bEnd.textContent = en ? 'Skip' : 'Saltar';
  bPrev.textContent = en ? 'Back' : 'Anterior';
  bPrev.disabled = i === 0;
  bNext.textContent = i === STEPS.length - 1 ? (en ? 'Finish' : 'Terminar') : en ? 'Next' : 'Seguinte';
  requestAnimationFrame(place);
  bNext.focus({ preventScroll: true });
}

function end() {
  idx = -1;
  document.body.classList.remove('touring');
  try {
    localStorage.setItem('surgiplan-tour', 'done');
  } catch {
    /* sem armazenamento */
  }
}

/** Abre a demonstração se não houver exame e começa a visita. */
export async function startTour() {
  ensureDom();
  $('help-pop').classList.add('hidden');
  if (document.body.classList.contains('no-exam')) {
    ($('btn-phantom') as HTMLButtonElement).click();
    const t0 = performance.now();
    while (performance.now() - t0 < 120000) {
      await new Promise((r) => setTimeout(r, 300));
      const s = (window as any).surgiplan?.state;
      if (!document.body.classList.contains('no-exam') && s?.labels && $('busy').classList.contains('hidden')) break;
    }
  }
  document.body.classList.add('touring');
  go(0);
}

export const tourActive = () => idx >= 0;
