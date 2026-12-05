/**
 * Idioma da interface (português / inglês).
 * O texto original (português) fica no HTML e no código; em inglês, cada texto e atributo
 * (title, placeholder, aria-label) com tradução no dicionário é substituído — incluindo o que é
 * acrescentado mais tarde à página. Textos sem tradução ficam em português.
 */
import { EN } from './en';

export type Lang = 'pt' | 'en';
const KEY = 'surgiplan-lang';
const ATTRS = ['title', 'placeholder', 'aria-label'] as const;

function detect(): Lang {
  const q = new URLSearchParams(location.search).get('lang');
  if (q === 'en' || q === 'pt') return q;
  try {
    const s = localStorage.getItem(KEY);
    if (s === 'en' || s === 'pt') return s;
  } catch {
    /* sem armazenamento */
  }
  return 'pt';
}

let lang: Lang = detect();
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
/** texto original (pt) de cada nó de texto já visto */
const original = new WeakMap<Text, string>();
let observer: MutationObserver | null = null;
let busy = false;
const listeners: ((l: Lang) => void)[] = [];

export const getLang = () => lang;
export const onLangChange = (f: (l: Lang) => void) => listeners.push(f);

/** Tradução de um texto (para código que monta mensagens). */
export function t(pt: string): string {
  if (lang === 'pt') return pt;
  return EN[norm(pt)] ?? pt;
}

function translateText(node: Text) {
  let orig = original.get(node);
  if (orig === undefined || (node.data !== orig && node.data !== translated(orig))) {
    orig = node.data;
    original.set(node, orig);
  }
  const want = lang === 'en' ? translated(orig) : orig;
  if (node.data !== want) node.data = want;
}

function translated(orig: string): string {
  const k = norm(orig);
  if (!k) return orig;
  const en = EN[k];
  if (!en) return orig;
  const lead = orig.match(/^\s*/)![0], trail = orig.match(/\s*$/)![0];
  return lead + en + trail;
}

function translateEl(el: Element) {
  for (const a of ATTRS) {
    const store = `data-pt-${a}`;
    const cur = el.getAttribute(a);
    if (cur === null) continue;
    let orig = el.getAttribute(store);
    if (orig === null || (cur !== orig && cur !== (EN[norm(orig)] ?? orig))) {
      orig = cur;
      el.setAttribute(store, orig);
    }
    const want = lang === 'en' ? EN[norm(orig)] ?? orig : orig;
    if (cur !== want) el.setAttribute(a, want);
  }
}

function walk(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) return translateText(root as Text);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') return;
  translateEl(el);
  const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let n: Node | null;
  while ((n = tw.nextNode())) {
    if (n.nodeType === Node.TEXT_NODE) translateText(n as Text);
    else translateEl(n as Element);
  }
}

function apply() {
  busy = true;
  try {
    document.documentElement.lang = lang === 'en' ? 'en' : 'pt-PT';
    walk(document.head.querySelector('title') ?? document.head);
    walk(document.body);
  } finally {
    busy = false;
  }
}

export function setLang(l: Lang) {
  lang = l;
  try {
    localStorage.setItem(KEY, l);
  } catch {
    /* sem armazenamento */
  }
  apply();
  for (const f of listeners) f(l);
}

/** Aplica o idioma e passa a traduzir o que for acrescentado à página. */
export function initI18n() {
  apply();
  observer = new MutationObserver((muts) => {
    if (busy || lang === 'pt') return;
    busy = true;
    try {
      for (const m of muts) {
        if (m.type === 'childList') m.addedNodes.forEach((n) => walk(n));
        else if (m.type === 'characterData') translateText(m.target as Text);
        else if (m.type === 'attributes' && m.target.nodeType === Node.ELEMENT_NODE) translateEl(m.target as Element);
      }
    } finally {
      busy = false;
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] });
}
