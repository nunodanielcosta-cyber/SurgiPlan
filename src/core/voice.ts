/**
 * Comandos de voz para o modo bloco (mãos livres): interpretação das frases reconhecidas, em português
 * e inglês. O reconhecimento é feito pelo navegador (Web Speech API).
 */

export type VoiceCommand =
  | { cmd: 'next' }
  | { cmd: 'prev' }
  | { cmd: 'first' }
  | { cmd: 'last' }
  | { cmd: 'rotate'; dir: 'left' | 'right' | 'up' | 'down' }
  | { cmd: 'zoom'; dir: 'in' | 'out' }
  | { cmd: 'view'; view: 'anterior' | 'lateral-d' | 'lateral-e' | 'superior' | 'posterior' | 'oblíqua' }
  | { cmd: 'show'; target: string; on: boolean }
  | { cmd: 'realistic'; on: boolean }
  | { cmd: 'reset' }
  | { cmd: 'stop' }
  | { cmd: 'exit' }
  | { cmd: 'help' };

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const has = (t: string, ...words: string[]) => words.some((w) => new RegExp(`(^| )${w}( |$)`).test(t));

/** Interpreta uma frase. Devolve null se não for um comando conhecido. */
export function parseCommand(raw: string): VoiceCommand | null {
  const t = norm(raw);
  if (!t) return null;
  if (has(t, 'ajuda', 'help', 'comandos', 'commands')) return { cmd: 'help' };
  if (has(t, 'parar de ouvir', 'stop listening', 'desligar voz', 'voice off')) return { cmd: 'stop' };
  if (has(t, 'sair', 'exit', 'fechar', 'close')) return { cmd: 'exit' };
  // visibilidade
  const showM = /^(mostrar|mostra|ver|show|ligar)( o| a| os| as| the)? (.+)$/.exec(t);
  const hideM = /^(esconder|esconde|ocultar|tirar|hide|desligar)( o| a| os| as| the)? (.+)$/.exec(t);
  if (showM || hideM) {
    const target = (showM ?? hideM)![3].trim();
    if (/realis|realist/.test(target)) return { cmd: 'realistic', on: !!showM };
    return { cmd: 'show', target, on: !!showM };
  }
  if (has(t, 'modo realista', 'realista', 'realistic')) return { cmd: 'realistic', on: true };
  if (has(t, 'cores', 'colors', 'colours', 'tecidos')) return { cmd: 'realistic', on: false };
  // câmara
  if (has(t, 'aproximar', 'aproxima', 'mais perto', 'zoom in', 'ampliar', 'amplia')) return { cmd: 'zoom', dir: 'in' };
  if (has(t, 'afastar', 'afasta', 'mais longe', 'zoom out', 'reduzir', 'reduz')) return { cmd: 'zoom', dir: 'out' };
  if (has(t, 'rodar', 'roda', 'girar', 'gira', 'rotate', 'turn')) {
    if (has(t, 'esquerda', 'left')) return { cmd: 'rotate', dir: 'left' };
    if (has(t, 'cima', 'up')) return { cmd: 'rotate', dir: 'up' };
    if (has(t, 'baixo', 'down')) return { cmd: 'rotate', dir: 'down' };
    return { cmd: 'rotate', dir: 'right' };
  }
  // vistas
  if (has(t, 'vista anterior', 'frente', 'de frente', 'front', 'anterior view')) return { cmd: 'view', view: 'anterior' };
  // passos
  if (has(t, 'seguinte', 'proximo', 'proxima', 'avancar', 'avanca', 'next', 'forward')) return { cmd: 'next' };
  if (has(t, 'anterior passo', 'passo anterior', 'anterior', 'voltar', 'volta', 'recuar', 'back', 'previous')) return { cmd: 'prev' };
  if (has(t, 'inicio', 'antes da cirurgia', 'primeiro', 'start', 'beginning')) return { cmd: 'first' };
  if (has(t, 'fim', 'final', 'ultimo', 'end', 'last')) return { cmd: 'last' };
  // vistas
  if (has(t, 'posterior', 'tras', 'back view')) return { cmd: 'view', view: 'posterior' };
  if (has(t, 'superior', 'cima', 'de cima', 'top')) return { cmd: 'view', view: 'superior' };
  if (has(t, 'obliqua', 'oblique')) return { cmd: 'view', view: 'oblíqua' };
  if (has(t, 'lateral direita', 'lado direito', 'right side', 'right lateral', 'perfil direito')) return { cmd: 'view', view: 'lateral-d' };
  if (has(t, 'lateral esquerda', 'lado esquerdo', 'left side', 'left lateral', 'perfil esquerdo')) return { cmd: 'view', view: 'lateral-e' };
  if (has(t, 'repor', 'reset', 'centrar', 'center', 'centre')) return { cmd: 'reset' };
  return null;
}

/** Correspondência aproximada entre o nome dito e as camadas/estruturas disponíveis. */
export function matchTarget(spoken: string, names: string[]): number {
  const s = norm(spoken);
  const syn: Record<string, string[]> = {
    osso: ['bone', 'ossos', 'esqueleto'],
    pele: ['skin'],
    musculo: ['muscle', 'musculos', 'partes moles'],
    gordura: ['fat'],
    'via aerea': ['airway'],
    tumor: ['tumour', 'tumor'],
    carotida: ['carotid', 'carotidas'],
    jugular: ['jugular'],
    nervo: ['nerve', 'nervos'],
    mandibula: ['mandible', 'jaw'],
    placa: ['plate'],
    guias: ['guides', 'guia'],
    implantes: ['implants', 'implante'],
  };
  let best = -1, bestScore = 0;
  names.forEach((n, i) => {
    const nn = norm(n);
    let score = 0;
    if (nn === s) score = 100;
    else if (nn.startsWith(s) || s.startsWith(nn)) score = 60;
    else if (nn.includes(s) || s.split(' ').some((w) => w.length > 3 && nn.includes(w))) score = 40;
    for (const [k, alts] of Object.entries(syn)) if (nn.includes(k) && (s.includes(k) || alts.some((a) => s.includes(a)))) score = Math.max(score, 50);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

export const VOICE_HELP_PT =
  '"seguinte" / "voltar" · "início" / "fim" · "rodar esquerda/direita/cima/baixo" · "aproximar" / "afastar" · "vista de frente / lateral direita / de cima" · "mostrar / esconder osso, pele, carótida…" · "realista" / "cores" · "repor" · "sair" · "parar de ouvir"';
