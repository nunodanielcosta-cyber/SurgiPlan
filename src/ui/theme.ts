/** Tema claro/escuro (preferência guardada neste navegador). As vistas 2D ficam sempre escuras. */
export type Theme = 'dark' | 'light';

export function getTheme(): Theme {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function initTheme(onChange: (t: Theme) => void) {
  let t: Theme = 'dark';
  try {
    t = localStorage.getItem('surgiplan-theme') === 'light' ? 'light' : 'dark';
  } catch {
    /* sem armazenamento */
  }
  const apply = (x: Theme) => {
    document.documentElement.dataset.theme = x;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', x === 'light' ? '#ffffff' : '#0a0e13');
    onChange(x);
  };
  apply(t);
  document.getElementById('tb-theme')!.onclick = () => {
    const n: Theme = getTheme() === 'light' ? 'dark' : 'light';
    try {
      localStorage.setItem('surgiplan-theme', n);
    } catch {
      /* sem armazenamento */
    }
    apply(n);
  };
}
