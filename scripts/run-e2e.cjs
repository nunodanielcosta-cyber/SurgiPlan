// Corre os testes no navegador que não precisam de dados de doentes (só o fantoma de demonstração).
// Requer a app servida em http://localhost:4173 (npm run build && npx vite preview --port 4173).
// Uso: node scripts/run-e2e.cjs [pasta-capturas]
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const out = process.argv[2] || 'e2e-output';
fs.mkdirSync(out, { recursive: true });
const TESTS = [
  ['smoke-e2e', [out]],
  ['e2e-autosave', []],
  ['e2e-pencil', [out]],
  ['e2e-extras', [out]],
  ['e2e-ux', [out]],
  ['e2e-structs', [out]],
  ['e2e-flap', [out]],
  ['e2e-fibula', [out]],
  ['e2e-mandible', [out]],
  ['e2e-oncology', [out]],
  ['e2e-airway', [out]],
  ['e2e-larynx', [out]],
  ['e2e-regions', [out]],
  ['e2e-head-neck', [out]],
  ['e2e-head-neck-4', [out]],
  ['e2e-procedures', [out]],
  ['e2e-additions', [out]],
  ['e2e-model', [out]],
  ['e2e-recon', [out]],
  ['e2e-or', [out]],
  ['e2e-realism', ['fantoma', out]],
];
const only = process.env.E2E_ONLY ? process.env.E2E_ONLY.split(',') : null;
let failed = 0;
for (const [name, args] of TESTS) {
  if (only && !only.includes(name)) continue;
  const t0 = Date.now();
  const run = () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, name + '.cjs'), ...args], { encoding: 'utf8', timeout: 15 * 60 * 1000 });
    const log = (r.stdout || '') + (r.stderr || '');
    // cada teste imprime "errors: [...]" com os erros da consola do navegador
    const m = log.match(/errors:?\s*(\[[^\]]*\])/);
    return { ok: r.status === 0 && (!m || /^\[\s*\]$/.test(m[1])), log };
  };
  let { ok, log } = run();
  // o WebGL por software dos servidores de CI é lento (capturas de ecrã podem expirar): repete uma vez
  let retried = false;
  if (!ok && process.env.CI) {
    console.log(log.split('\n').slice(-15).join('\n'));
    ({ ok, log } = run());
    retried = true;
  }
  console.log(`${ok ? '✔' : '✘'} ${name} (${((Date.now() - t0) / 1000).toFixed(0)} s)${retried ? ' — repetido' : ''}`);
  if (!ok) {
    failed++;
    console.log(log.split('\n').slice(-40).join('\n'));
  }
}
console.log(failed ? `${failed} teste(s) falharam.` : 'Todos os testes no navegador passaram.');
process.exit(failed ? 1 : 0);
