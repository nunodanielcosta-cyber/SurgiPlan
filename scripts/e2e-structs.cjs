// Teste de fumo no browser (structs). Pré-requisitos: npm run build && npx vite preview --port 4173; Playwright instalado.
// Uso: node scripts/e2e-structs.cjs <pasta-capturas>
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
  console.log('structs:', await page.evaluate(() => window.surgiplan.state.structDefs.map(d => d.name + (d.critical ? '⚠' : '')).join(', ')));
  // transparência para ver estruturas
  await page.evaluate(() => { const s = window.surgiplan.state, v = window.surgiplan.viewer; s.defs[0].opacity = 0.25; v.updateLabel(s.defs[0]); for (const i of [1,2]) { s.defs[i].visible = false; v.updateLabel(s.defs[i]); } s.defs[4].visible=false; v.updateLabel(s.defs[4]); });
  await page.click('#view-buttons button[data-view="oblíqua"]'); await page.waitForTimeout(500);
  await page.screenshot({ path: out + '/s-01-structs.png' });
  await page.evaluate(() => { const s = window.surgiplan.state, v = window.surgiplan.viewer; s.defs[0].opacity = 1; v.updateLabel(s.defs[0]); for (const i of [1,2,4]) { s.defs[i].visible = true; v.updateLabel(s.defs[i]); } });

  // ressecção cervical lateral direita, profunda, com preservação
  await page.click('#view-buttons button[data-view="anterior"]');
  await page.click('button[data-mode="region"]');
  await page.click('.chip[data-preset="muscle"]');
  await page.fill('#r-depth', '45');
  const proj = async (p) => page.evaluate((p) => { const v = window.surgiplan.viewer; const s = v.toScene(p).project(v.camera); const r = v.renderer.domElement.getBoundingClientRect(); return { x: r.left + (s.x + 1) / 2 * r.width, y: r.top + (1 - s.y) / 2 * r.height }; }, p);
  for (const [x, z] of [[-50, -80], [-12, -80], [-12, -135], [-50, -135]]) { const s = await proj([x, -60, z]); await page.mouse.click(s.x, s.y); }
  console.log('info:', await page.textContent('#tool-info'));
  await page.click('#btn-apply'); await idle(); await page.waitForTimeout(500);
  console.log('log:', (await page.textContent('#log')).replace(/\s+/g, ' '));
  await page.click('#view-buttons button[data-view="oblíqua"]'); await page.waitForTimeout(500);
  await page.screenshot({ path: out + '/s-02-dissection.png' });

  // crescimento de região a partir da vista axial: carótida esquerda
  await page.locator('#structs .layer').first().locator('button').click(); // remove a carótida esq. do fantoma
  await idle();
  await page.click('#btn-grow');
  await page.fill('#g-name', 'Carótida (crescimento)');
  await page.evaluate(() => { const v = window.surgiplan.state.volume; const ijk = [25, -7, -110].map((x, a) => Math.round((x - v.origin[a]) / v.spacing[a])); window.surgiplan.slicePick(ijk); });
  await page.waitForTimeout(300);
  console.log('grow:', await page.textContent('#tool-info'));
  await page.screenshot({ path: out + '/s-03-grow-preview.png' });
  await page.click('#btn-apply'); await idle(); await page.waitForTimeout(400);
  console.log('structs after grow:', await page.evaluate(() => window.surgiplan.state.structDefs.map(d => d.name).join(', ')));
  await page.click('button[data-mode="navigate"]');
  await page.evaluate(() => { const s = window.surgiplan.state, v = window.surgiplan.viewer; s.defs[0].opacity = 0.25; v.updateLabel(s.defs[0]); for (const i of [1,2,4]) { s.defs[i].visible = false; v.updateLabel(s.defs[i]); } });
  await page.click('#view-buttons button[data-view="anterior"]'); await page.waitForTimeout(500);
  await page.screenshot({ path: out + '/s-04-after.png' });
  console.log('errors', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
