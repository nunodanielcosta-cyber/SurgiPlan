// Teste de fumo no browser (flap). Pré-requisitos: npm run build && npx vite preview --port 4173; Playwright instalado.
// Uso: node scripts/e2e-flap.cjs <pasta-capturas>
const { chromium } = require('playwright');
const out = process.argv[2];
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  // o WebGL por software dos servidores de CI é lento: navegação e capturas com mais margem
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?demo&todas');
  const idle = () => page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 120000 });
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.crit && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 180000 });
  const proj = async (p) => page.evaluate((p) => { const v = window.surgiplan.viewer; const s = v.toScene(p).project(v.camera); const r = v.renderer.domElement.getBoundingClientRect(); return { x: r.left + (s.x + 1) / 2 * r.width, y: r.top + (1 - s.y) / 2 * r.height }; }, p);
  await page.click('button[data-mode="flap"]');
  // romboide na região frontal (testa)
  await page.click('#view-buttons button[data-view="anterior"]'); await page.waitForTimeout(300);
  let s = await proj([25, -90, 75]); await page.mouse.click(s.x, s.y);
  await page.fill('#f-radius', '11'); await page.dispatchEvent('#f-radius', 'input');
  await page.waitForTimeout(400);
  await page.screenshot({ path: out + '/f-01-design.png' });
  const t0 = Date.now();
  await page.click('#btn-apply'); await idle();
  console.log('sim ms', Date.now() - t0, '|', (await page.textContent('#f-metrics')));
  await page.waitForTimeout(300);
  await page.screenshot({ path: out + '/f-02-sim.png' });
  await page.fill('#f-progress', '0.5'); await page.dispatchEvent('#f-progress', 'input'); await page.waitForTimeout(300);
  await page.screenshot({ path: out + '/f-03-half.png' });
  // avanço na bochecha esquerda, orientado para trás (−90°)
  await page.click('#view-buttons button[data-view="lateral-e"]'); await page.waitForTimeout(300);
  await page.selectOption('#f-type', 'advancement');
  s = await proj([70, -40, 0]); await page.mouse.click(s.x, s.y);
  await page.fill('#f-angle', '-90'); await page.dispatchEvent('#f-angle', 'input');
  await page.fill('#f-ratio', '2'); await page.dispatchEvent('#f-ratio', 'input');
  await page.waitForTimeout(300);
  await page.screenshot({ path: out + '/f-04-adv-design.png' });
  await page.click('#btn-apply'); await idle(); await page.waitForTimeout(300);
  console.log('adv |', (await page.textContent('#f-metrics')));
  await page.screenshot({ path: out + '/f-05-adv-sim.png' });
  console.log('log:', (await page.textContent('#log')).replace(/\s+/g, ' '));
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
