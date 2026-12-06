/** Pesquisa tolerante (sem acentos, por palavras, prefixos valem mais) para a paleta de comandos. */

export const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** sinónimos clínicos/coloquiais → termos usados na interface */
const SYNONYMS: Record<string, string> = {
  dicom: 'abrir exame',
  tac: 'exame',
  ct: 'exame',
  rm: 'ressonancia',
  mri: 'ressonancia',
  pdf: 'relatorio',
  imprimir: 'relatorio',
  stl: 'stl exportar',
  '3d': 'stl modelo',
  nervo: 'estrutura critica',
  osso: 'mandibula osso',
  dente: 'implante',
  dentes: 'implante',
  opg: 'panoramica',
  ortopantomografia: 'panoramica',
  voz: 'comandos de voz',
  posop: 'pos operatoria',
  undo: 'desfazer',
};

export interface SearchItem {
  /** texto principal (nome do botão ou do cartão) */
  label: string;
  /** contexto (etapa › cartão) e dicas (title) */
  context: string;
}

/** Pontuação de 0 (sem correspondência) para cima. Todas as palavras da pesquisa têm de aparecer. */
export function score(query: string, item: SearchItem): number {
  const q = normalize(query);
  if (!q) return 1;
  const label = normalize(item.label), ctx = normalize(item.context);
  const words = q.split(' ');
  let total = 0;
  for (const w of words) {
    const alt = SYNONYMS[w];
    const s = Math.max(wordScore(w, label, ctx), alt ? 0.8 * Math.max(...alt.split(' ').map((a) => wordScore(a, label, ctx))) : 0);
    if (s <= 0) return 0;
    total += s;
  }
  if (label.startsWith(q)) total += 4;
  else if (label.includes(q)) total += 2;
  // rótulos curtos (ações diretas) primeiro
  return total + 1 / (1 + label.length / 40);
}

function wordScore(w: string, label: string, ctx: string): number {
  const lw = label.split(' '), cw = ctx.split(' ');
  if (lw.includes(w)) return 5;
  if (lw.some((x) => x.startsWith(w))) return 4;
  if (w.length >= 3 && label.includes(w)) return 2.5;
  if (cw.includes(w)) return 2;
  if (cw.some((x) => x.startsWith(w))) return 1.5;
  if (w.length >= 4 && ctx.includes(w)) return 1;
  return 0;
}

export function search<T extends SearchItem>(query: string, items: T[], limit = 12): T[] {
  return items
    .map((it, i) => ({ it, s: score(query, it), i }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.it);
}
