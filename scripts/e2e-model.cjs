// Teste no browser da etapa «Modelo» (atlas anatómico do pescoço ajustado ao fantoma).
// Pré-requisitos: npm run build && npx vite preview --port 4173. Uso: node scripts/e2e-model.cjs <pasta-capturas>
const { chromium } = require('playwright');
const path = require('path');
const out = process.argv[2];
const check = (ok, msg) => { if (!ok) throw new Error('falhou: ' + msg); console.log('ok:', msg); };
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4173/?demo');
  const idle = () => page.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 180000 });
  await page.waitForFunction(() => { const s = window.surgiplan?.state; return s && s.labels && s.structDefs.length && document.getElementById('busy').classList.contains('hidden'); }, null, { timeout: 180000 });
  await page.click('.rail-btn[data-tab="modelo"]');
  check(await page.isVisible('#md-run'), 'etapa Modelo visível');
  await page.click('#md-run'); await idle();
  const sum = (await page.textContent('#md-summary')).replace(/\s+/g, ' ');
  console.log('resumo |', sum.slice(0, 400));
  check(/da imagem/.test(sum) && /por relação/.test(sum), 'resumo com origens');
  const rows = await page.$$eval('#md-table tr[data-id]', (r) => r.length);
  check(rows > 60, `tabela com ${rows} estruturas`);
  const vis = await page.evaluate(() => window.surgiplan.modelTool.visibleCount());
  check(vis > 20, `${vis} estruturas desenhadas`);
  await page.click('#view-buttons button[data-view="lateral-d"]');
  await page.evaluate(() => { const c = document.getElementById('md-only'); c.checked = true; c.dispatchEvent(new Event('change')); });
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, 'model-only-lat.png') });
  await page.click('#view-buttons button[data-view="anterior"]');
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, 'model-only-ant.png') });
  // clique numa linha (vago dto.) → cursor e destaque
  await page.click('#md-table tr[data-id="vagus:R"]');
  const cur = await page.evaluate(() => [...window.surgiplan.state.cursor]);
  console.log('cursor', cur);
  // marco corrigido à mão: o cursor passa a ser o hioide
  await page.click('#md-lm-box summary');
  await page.click('#md-lm button[data-lm="Hy"]'); await idle();
  const hy = await page.evaluate(() => window.surgiplan.modelTool.model.landmarks.find((l) => l.key === 'Hy').source);
  check(hy === 'manual', 'marco à mão');
  await page.click('#md-lm button[data-lm="Hy"][data-act="clear"]'); await idle();
  // converter em estruturas do plano
  const before = await page.evaluate(() => window.surgiplan.state.structDefs.length);
  await page.evaluate(() => { const c = document.getElementById('md-only'); c.checked = false; c.dispatchEvent(new Event('change')); });
  await page.click('#md-to-struct'); await idle();
  const after = await page.evaluate(() => window.surgiplan.state.structDefs.filter((d) => /\(modelo\)/.test(d.name)).map((d) => d.name));
  console.log('estruturas do modelo:', after.length, after.slice(0, 6).join(' | '));
  check(after.length > 8 && (await page.evaluate(() => window.surgiplan.state.structDefs.length)) > before, 'estruturas criadas');
  await page.screenshot({ path: path.join(out, 'model-panel.png') });
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
