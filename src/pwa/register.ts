/**
 * Regista o service worker (modo offline e isolamento de origem para a IA multi-thread).
 * Na primeira visita a página ainda não está isolada: recarrega uma vez, só se ainda não houver
 * nenhum exame aberto (para nunca perder trabalho).
 */
export function registerServiceWorker() {
  if (import.meta.env.DEV || !('serviceWorker' in navigator)) return;
  if (new URLSearchParams(location.search).has('nosw')) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .then(() => {
        if (self.crossOriginIsolated) return;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          let reloaded = false;
          try {
            reloaded = sessionStorage.getItem('surgiplan-coi') === '1';
            sessionStorage.setItem('surgiplan-coi', '1');
          } catch {
            reloaded = true;
          }
          if (!reloaded && document.body.classList.contains('no-exam')) location.reload();
        });
      })
      .catch(() => {
        /* alojamento sem service workers (ex.: pré-visualização): a app funciona na mesma */
      });
  });
}
